import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@platform/config", () => ({
  env: { TELEMETRY_ENABLED: true, REDIS_URL: "redis://localhost:6379" },
}));
vi.mock("@platform/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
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
const { getSerializedMetrics, observeTableSizes } =
  await import("./metrics.js");

const ROWS = "openwind_table_rows_estimate";
const BYTES = "openwind_table_size_bytes";

function sampleFor(text: string, name: string, table: string) {
  for (const line of text.split("\n")) {
    if (line.startsWith(`${name}{`) && line.includes(`table="${table}"`)) {
      return Number(line.split(" ").pop());
    }
  }
  return undefined;
}

afterEach(() => {
  observeTableSizes(async () => []);
});

describe("table size gauges (#1205)", () => {
  it("exposes the rows estimate and the size for each table the reader returns", async () => {
    observeTableSizes(async () => [
      { table: "t_both", rowsEstimate: 1234, sizeBytes: 56_789 },
    ]);
    const text = await getSerializedMetrics();
    expect(sampleFor(text, ROWS, "t_both")).toBe(1234);
    expect(sampleFor(text, BYTES, "t_both")).toBe(56_789);
  });

  it("leaves the rows series out while the estimate is unknown, and still reports the size", async () => {
    observeTableSizes(async () => [
      { table: "t_unanalysed", rowsEstimate: null, sizeBytes: 8192 },
    ]);
    const text = await getSerializedMetrics();
    expect(sampleFor(text, ROWS, "t_unanalysed")).toBeUndefined();
    expect(sampleFor(text, BYTES, "t_unanalysed")).toBe(8192);
  });

  it("does not fail the scrape when the reader throws", async () => {
    observeTableSizes(async () => {
      throw new Error("db down");
    });
    await expect(getSerializedMetrics()).resolves.toContain("# HELP");
  });
});
