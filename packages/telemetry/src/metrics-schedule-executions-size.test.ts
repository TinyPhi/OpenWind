import { afterEach, describe, expect, it, vi } from "vitest";

const mockEnv = {
  TELEMETRY_ENABLED: true,
  REDIS_URL: "redis://localhost:6379",
};
vi.mock("@platform/config", () => ({ env: mockEnv }));

const mockWarn = vi.fn();
vi.mock("@platform/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: (...args: unknown[]) => mockWarn(...args),
    error: vi.fn(),
  },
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
const MEASURED = "openwind_schedule_executions_measured_timestamp_seconds";
const REPORT_KEY = "ops:schedule-executions-size:report";
const MEASURED_AT = "2026-12-04T10:00:00.000Z";

/** The value of one series in the Prometheus exposition text, or null if absent. */
function valueOf(text: string, name: string): number | null {
  const m = new RegExp(`^${name}(?:\\{[^}]*\\})? (\\S+)`, "m").exec(text);
  return m?.[1] === undefined ? null : Number(m[1]);
}

function store(report: unknown): void {
  redisGet.mockImplementation(async (key) =>
    key === REPORT_KEY
      ? typeof report === "string"
        ? report
        : JSON.stringify(report)
      : null,
  );
}

// Warnings are rate-limited by wall-clock time, so each test that expects one starts a window later.
let clock = Date.parse("2026-12-04T00:00:00Z");
function advanceClock(ms: number): void {
  clock += ms;
  vi.spyOn(Date, "now").mockReturnValue(clock);
}

afterEach(() => {
  redisGet.mockReset();
  mockWarn.mockClear();
  vi.restoreAllMocks();
});

// The SDK keeps the last value a gauge exported for the life of the process, so the cases that
// expect an absent series run first and the one that stores a full report runs last.
describe("schedule_executions size gauges", () => {
  it("are absent, and quiet, when no measurement is stored", async () => {
    redisGet.mockResolvedValue(null);

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBeNull();
    expect(valueOf(text, ROWS)).toBeNull();
    expect(valueOf(text, MEASURED)).toBeNull();
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("log a warning, at most once every 10 minutes, when the stored value is not JSON", async () => {
    store("not json");
    advanceClock(60 * 60 * 1000);

    const first = await getSerializedMetrics();
    await getSerializedMetrics();

    expect(valueOf(first, BYTES)).toBeNull();
    expect(valueOf(first, MEASURED)).toBeNull();
    expect(mockWarn).toHaveBeenCalledTimes(1);

    advanceClock(11 * 60 * 1000);
    await getSerializedMetrics();

    expect(mockWarn).toHaveBeenCalledTimes(2);
  });

  it("expose nothing, and warn, for a report whose bytes are not a count", async () => {
    store({ measuredAt: MEASURED_AT, bytes: "lots", rows: 10 });
    advanceClock(60 * 60 * 1000);

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBeNull();
    expect(valueOf(text, ROWS)).toBeNull();
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it("expose nothing, and warn, for a report with a negative row count or no valid time", async () => {
    store({ measuredAt: MEASURED_AT, bytes: 8192, rows: -5 });
    advanceClock(60 * 60 * 1000);

    const negative = await getSerializedMetrics();

    expect(valueOf(negative, BYTES)).toBeNull();
    expect(mockWarn).toHaveBeenCalledTimes(1);

    store({ measuredAt: "yesterday-ish", bytes: 8192, rows: 10 });
    advanceClock(60 * 60 * 1000);

    const badTime = await getSerializedMetrics();

    expect(valueOf(badTime, BYTES)).toBeNull();
    expect(valueOf(badTime, MEASURED)).toBeNull();
    expect(mockWarn).toHaveBeenCalledTimes(2);
  });

  it("omit the rows when the table has not been analyzed yet, but keep the bytes and the time", async () => {
    store({ measuredAt: MEASURED_AT, bytes: 8192, rows: null });

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBe(8192);
    expect(valueOf(text, MEASURED)).toBe(Date.parse(MEASURED_AT) / 1000);
    expect(valueOf(text, ROWS)).toBeNull();
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("expose the stored bytes, row estimate and measurement time, reading Redis once per scrape", async () => {
    store({ measuredAt: MEASURED_AT, bytes: 12345678, rows: 4200000 });

    const text = await getSerializedMetrics();

    expect(valueOf(text, BYTES)).toBe(12345678);
    expect(valueOf(text, ROWS)).toBe(4200000);
    expect(valueOf(text, MEASURED)).toBe(Date.parse(MEASURED_AT) / 1000);
    expect(
      redisGet.mock.calls.filter(([key]) => key === REPORT_KEY),
    ).toHaveLength(1);
  });
});
