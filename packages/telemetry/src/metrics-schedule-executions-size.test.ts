import { afterEach, describe, expect, it, vi } from "vitest";

const mockEnv = {
  TELEMETRY_ENABLED: true,
  REDIS_URL: "redis://localhost:6379",
};
vi.mock("@platform/config", () => ({ env: mockEnv }));

vi.mock("@platform/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const redisGet = vi.fn<(key: string) => Promise<string | null>>();
vi.mock("@platform/redis", () => ({
  getRedis: () => ({
    on: vi.fn(),
    quit: vi.fn(),
    keys: vi.fn().mockResolvedValue([]),
    smembers: vi.fn().mockResolvedValue([]),
    scard: vi.fn().mockResolvedValue(0),
    get: (key: string) => redisGet(key),
  }),
  readSupersetSelfcheck: vi.fn().mockResolvedValue(null),
  readSupersetSweptAt: vi.fn().mockResolvedValue(null),
  readSupersetUnreconciledCount: vi.fn().mockResolvedValue(null),
  readSupersetUnreconciledEntries: vi.fn().mockResolvedValue(null),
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

const ROWS = "openwind_schedule_executions_rows";
const BYTES = "openwind_schedule_executions_bytes";
const REPORT_KEY = "ops:schedule-executions-size:report";

/** The value of one series in the Prometheus exposition text, or null if absent. */
function valueOf(text: string, name: string): number | null {
  const m = new RegExp(`^${name}(?:\\{[^}]*\\})? (\\S+)`, "m").exec(text);
  return m?.[1] === undefined ? null : Number(m[1]);
}

afterEach(() => {
  redisGet.mockReset();
});

// The SDK keeps the last value a gauge exported for the life of the process, so the cases that
// expect an absent series run first and the one that stores a full report runs last.
describe("schedule_executions size gauges", () => {
  it("are absent when no measurement is stored", async () => {
    redisGet.mockResolvedValue(null);

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBeNull();
    expect(valueOf(text, ROWS)).toBeNull();
  });

  it("survive Redis returning something that is not JSON", async () => {
    redisGet.mockResolvedValue("not json");

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBeNull();
    expect(valueOf(text, ROWS)).toBeNull();
  });

  it("ignore a malformed or negative stored value instead of inventing a sample", async () => {
    redisGet.mockResolvedValue(
      JSON.stringify({ bytes: "lots", rows: -5, measuredAt: "x" }),
    );

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBeNull();
    expect(valueOf(text, ROWS)).toBeNull();
  });

  it("omit the rows when the table has not been analyzed yet, but keep the bytes", async () => {
    redisGet.mockResolvedValue(
      JSON.stringify({
        measuredAt: "2026-12-04T10:00:00.000Z",
        bytes: 8192,
        rows: null,
      }),
    );

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBe(8192);
    expect(valueOf(text, ROWS)).toBeNull();
  });

  it("expose the stored bytes and row estimate", async () => {
    redisGet.mockImplementation(async (key) =>
      key === REPORT_KEY
        ? JSON.stringify({
            measuredAt: "2026-12-04T10:00:00.000Z",
            bytes: 12345678,
            rows: 4200000,
          })
        : null,
    );

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBe(12345678);
    expect(valueOf(text, ROWS)).toBe(4200000);
  });
});
