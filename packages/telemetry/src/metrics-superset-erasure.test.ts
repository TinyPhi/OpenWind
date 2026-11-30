import { afterEach, describe, expect, it, vi } from "vitest";

const mockEnv = {
  TELEMETRY_ENABLED: true,
  REDIS_URL: "redis://localhost:6379",
};
vi.mock("@platform/config", () => ({ env: mockEnv }));

const mockLogDebug = vi.fn();
vi.mock("@platform/logger", () => ({
  logger: {
    debug: (...args: unknown[]) => mockLogDebug(...args),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const redisReads = {
  sweptAt: vi.fn<() => Promise<number | null>>(),
  count: vi.fn<() => Promise<number | null>>(),
  entries:
    vi.fn<
      () => Promise<
        { tenantId: string; subjectHash: string; createdAt: number }[] | null
      >
    >(),
};
vi.mock("@platform/redis", () => ({
  getRedis: () => ({
    on: vi.fn(),
    quit: vi.fn(),
    keys: vi.fn().mockResolvedValue([]),
    smembers: vi.fn().mockResolvedValue([]),
    scard: vi.fn().mockResolvedValue(0),
    get: vi.fn().mockResolvedValue(null),
  }),
  readSupersetSelfcheck: vi.fn().mockResolvedValue(null),
  readSupersetSweptAt: () => redisReads.sweptAt(),
  readSupersetUnreconciledCount: () => redisReads.count(),
  readSupersetUnreconciledEntries: () => redisReads.entries(),
}));

vi.mock("bullmq", () => ({
  Queue: class MockQueue {
    async getJobCounts() {
      return { active: 0, waiting: 0, delayed: 0, failed: 0 };
    }
  },
  Worker: class MockWorker {},
}));

await import("./instrumentation.js");
const { getSerializedMetrics } = await import("./metrics.js");

const COUNT = "openwind_superset_erasure_unreconciled_older_than_1h";
const AGE = "openwind_superset_erasure_oldest_open_age_seconds";
const SWEPT = "openwind_superset_erasure_last_sweep_timestamp_seconds";

interface Sample {
  labels: Record<string, string>;
  value: number;
}

/** The samples of one metric from the Prometheus exposition text. */
function samples(text: string, name: string): Sample[] {
  const out: Sample[] = [];
  for (const line of text.split("\n")) {
    const m = new RegExp(`^${name}(?:\\{([^}]*)\\})? (\\S+)`).exec(line);
    if (!m) continue;
    const labels: Record<string, string> = {};
    for (const pair of (m[1] ?? "").matchAll(/(\w+)="([^"]*)"/g)) {
      labels[pair[1] as string] = pair[2] as string;
    }
    out.push({ labels, value: Number(m[2]) });
  }
  return out;
}

afterEach(() => {
  vi.useRealTimers();
  mockLogDebug.mockClear();
  redisReads.sweptAt.mockReset();
  redisReads.count.mockReset();
  redisReads.entries.mockReset();
});

// The SDK keeps every series it has exported for the life of the process, so each test uses its
// own tenant ids and looks only at its own series.
function ageOf(text: string, tenantId: string) {
  return samples(text, AGE).find((s) => s.labels["tenant_id"] === tenantId);
}

describe("Superset erasure gauges (#1138, #1141, #1195)", () => {
  it("reports the true count as one unlabelled series, whatever the entry cap kept", async () => {
    redisReads.count.mockResolvedValue(450);
    redisReads.entries.mockResolvedValue([
      { tenantId: "c1", subjectHash: "h1", createdAt: Date.now() - 1000 },
    ]);

    const found = samples(await getSerializedMetrics(), COUNT);
    expect(found).toHaveLength(1);
    expect(found[0]?.value).toBe(450);
    expect(found[0]?.labels["tenant_id"]).toBeUndefined();

    redisReads.count.mockResolvedValue(0);
    redisReads.entries.mockResolvedValue([]);
    const after = samples(await getSerializedMetrics(), COUNT);
    expect(after.map((s) => s.value)).toEqual([0]);
  });

  it("leaves the count where it was when Redis has no value", async () => {
    redisReads.count.mockResolvedValue(7);
    redisReads.entries.mockResolvedValue([]);
    await getSerializedMetrics();

    redisReads.count.mockResolvedValue(null);
    redisReads.entries.mockResolvedValue(null);
    const found = samples(await getSerializedMetrics(), COUNT);
    expect(found.map((s) => s.value)).toEqual([7]);
  });

  it("exports the tenant id only, never a subject identifier", async () => {
    redisReads.count.mockResolvedValue(1);
    redisReads.entries.mockResolvedValue([
      {
        tenantId: "p1",
        subjectHash: "11111111-2222-5333-8444-555555555555",
        createdAt: Date.now() - 86_400_000,
      },
    ]);

    const text = await getSerializedMetrics();
    expect(text).not.toContain("11111111-2222-5333-8444-555555555555");
    expect(text).not.toContain("subject_hash");
    const found = ageOf(text, "p1");
    expect(found).toBeDefined();
    expect(
      Object.keys(found?.labels ?? {}).filter(
        (k) =>
          k !== "otel_scope_name" &&
          k !== "otel_scope_version" &&
          k !== "otel_scope_schema_url",
      ),
    ).toEqual(["tenant_id"]);
  });

  it("reports each tenant's oldest open erasure, derived from createdAt at scrape time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-24T12:00:00Z"));
    const day = 86_400_000;
    redisReads.count.mockResolvedValue(3);
    redisReads.entries.mockResolvedValue([
      { tenantId: "a1", subjectHash: "old", createdAt: Date.now() - 8 * day },
      { tenantId: "a1", subjectHash: "newer", createdAt: Date.now() - 2 * day },
      {
        tenantId: "a2",
        subjectHash: "young",
        createdAt: Date.now() - 2 * 3_600_000,
      },
    ]);

    const text = await getSerializedMetrics();
    expect(ageOf(text, "a1")?.value).toBe(8 * 86_400);
    expect(ageOf(text, "a2")?.value).toBe(7_200);

    // The same stored entries five minutes later: the age grew, nothing was rewritten.
    vi.setSystemTime(new Date("2026-11-24T12:05:00Z"));
    const later = await getSerializedMetrics();
    expect(ageOf(later, "a1")?.value).toBe(8 * 86_400 + 300);
  });

  it("follows a tenant's oldest erasure when it completes, and drops the tenant to 0 once none is left (the exporter would otherwise freeze its last age)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-24T12:00:00Z"));
    const day = 86_400_000;
    redisReads.count.mockResolvedValue(2);
    redisReads.entries.mockResolvedValue([
      { tenantId: "r1", subjectHash: "done", createdAt: Date.now() - 9 * day },
      { tenantId: "r1", subjectHash: "stuck", createdAt: Date.now() - 3 * day },
    ]);
    expect(ageOf(await getSerializedMetrics(), "r1")?.value).toBe(9 * 86_400);

    redisReads.count.mockResolvedValue(1);
    redisReads.entries.mockResolvedValue([
      { tenantId: "r1", subjectHash: "stuck", createdAt: Date.now() - 3 * day },
    ]);
    expect(ageOf(await getSerializedMetrics(), "r1")?.value).toBe(3 * 86_400);

    redisReads.count.mockResolvedValue(0);
    redisReads.entries.mockResolvedValue([]);
    expect(ageOf(await getSerializedMetrics(), "r1")?.value).toBe(0);
    expect(ageOf(await getSerializedMetrics(), "r1")?.value).toBe(0);
  });

  it("keeps the last ages when Redis has no snapshot, rather than resetting them", async () => {
    const created = Date.now() - 10 * 86_400_000;
    redisReads.count.mockResolvedValue(1);
    redisReads.entries.mockResolvedValue([
      { tenantId: "k1", subjectHash: "h", createdAt: created },
    ]);
    const before = await getSerializedMetrics();
    const seen = ageOf(before, "k1")?.value as number;
    expect(seen).toBeGreaterThan(9 * 86_400);

    redisReads.count.mockResolvedValue(null);
    redisReads.entries.mockResolvedValue(null);
    const during = await getSerializedMetrics();
    expect(ageOf(during, "k1")?.value).toBeGreaterThanOrEqual(seen);

    redisReads.entries.mockRejectedValue(new Error("redis down"));
    const down = await getSerializedMetrics();
    expect(ageOf(down, "k1")?.value).toBeGreaterThanOrEqual(seen);
  });

  it("never reports a negative age for a createdAt slightly ahead of this clock", async () => {
    redisReads.count.mockResolvedValue(1);
    redisReads.entries.mockResolvedValue([
      { tenantId: "n1", subjectHash: "h", createdAt: Date.now() + 60_000 },
    ]);

    const text = await getSerializedMetrics();
    expect(ageOf(text, "n1")?.value).toBe(0);
  });
});

describe("last sweep time gauge and callback errors (#1195 S-N1, S-N2)", () => {
  it("reports when the sweep last published, and holds that value when Redis has none", async () => {
    redisReads.sweptAt.mockResolvedValue(1_800_000_000);
    const first = samples(await getSerializedMetrics(), SWEPT);
    expect(first.map((s) => s.value)).toEqual([1_800_000_000]);

    // The exporter keeps a series at its last value once the callback stops observing it, which is
    // what makes a stopped monitor read as stale: time() - this keeps growing.
    redisReads.sweptAt.mockResolvedValue(null);
    const held = samples(await getSerializedMetrics(), SWEPT);
    expect(held.map((s) => s.value)).toEqual([1_800_000_000]);
  });

  it("logs a failing callback at debug instead of swallowing it, and the scrape still works", async () => {
    redisReads.sweptAt.mockRejectedValue(new Error("redis down"));
    redisReads.count.mockRejectedValue(new Error("redis down"));
    redisReads.entries.mockRejectedValue(new Error("redis down"));

    const text = await getSerializedMetrics();

    expect(text).toContain("openwind_");
    const messages = mockLogDebug.mock.calls.map((c) => String(c[1]));
    expect(messages).toEqual(
      expect.arrayContaining([
        "superset erasure last-sweep gauge callback failed",
        "superset erasure unreconciled count gauge callback failed",
        "superset erasure oldest-open-age gauge callback failed",
      ]),
    );
    expect(mockLogDebug).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.stringContaining("redis down") }),
      expect.any(String),
    );
  });
});
