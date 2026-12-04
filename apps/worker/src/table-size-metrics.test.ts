import { beforeEach, describe, expect, it, vi } from "vitest";

const mockExecute = vi.fn();
vi.mock("@platform/db", () => ({
  db: { execute: (...args: unknown[]) => mockExecute(...args) },
}));
const mockObserve = vi.fn();
vi.mock("@platform/telemetry", () => ({
  observeTableSizes: (...args: unknown[]) => mockObserve(...args),
}));

const {
  readTrackedTableSizes,
  clearTableSizeCache,
  registerTableSizeMetrics,
  TABLE_SIZE_CACHE_MS,
} = await import("./table-size-metrics.js");

beforeEach(() => {
  clearTableSizeCache();
  mockExecute.mockReset();
  mockObserve.mockReset();
});

describe("readTrackedTableSizes (#1205)", () => {
  it("returns the rows estimate and the total size of schedule_executions", async () => {
    mockExecute.mockResolvedValue([{ rows: "1500000", bytes: "734003200" }]);

    expect(await readTrackedTableSizes(0)).toEqual([
      {
        table: "schedule_executions",
        rowsEstimate: 1_500_000,
        sizeBytes: 734_003_200,
      },
    ]);
  });

  it("reads the catalog once inside the cache window, and again after it", async () => {
    mockExecute.mockResolvedValue([{ rows: 10, bytes: 100 }]);

    await readTrackedTableSizes(0);
    await readTrackedTableSizes(TABLE_SIZE_CACHE_MS - 1);
    expect(mockExecute).toHaveBeenCalledTimes(1);

    await readTrackedTableSizes(TABLE_SIZE_CACHE_MS);
    expect(mockExecute).toHaveBeenCalledTimes(2);
  });

  it("treats a table that has never been analysed (reltuples -1) as an unknown row count", async () => {
    mockExecute.mockResolvedValue([{ rows: -1, bytes: 8192 }]);

    expect(await readTrackedTableSizes(0)).toEqual([
      { table: "schedule_executions", rowsEstimate: null, sizeBytes: 8192 },
    ]);
  });

  it("skips a table that does not exist", async () => {
    mockExecute.mockResolvedValue([]);

    expect(await readTrackedTableSizes(0)).toEqual([]);
  });

  it("does not cache a failed read", async () => {
    mockExecute.mockRejectedValueOnce(new Error("db down"));
    await expect(readTrackedTableSizes(0)).rejects.toThrow("db down");

    mockExecute.mockResolvedValue([{ rows: 5, bytes: 50 }]);
    expect(await readTrackedTableSizes(1)).toHaveLength(1);
  });
});

describe("registerTableSizeMetrics", () => {
  it("hands telemetry a reader backed by the cached catalog read", async () => {
    mockExecute.mockResolvedValue([{ rows: 5, bytes: 50 }]);
    registerTableSizeMetrics();

    const reader = mockObserve.mock.calls[0]?.[0] as () => Promise<unknown>;
    expect(await reader()).toEqual([
      { table: "schedule_executions", rowsEstimate: 5, sizeBytes: 50 },
    ]);
  });
});
