import { describe, it, expect, vi, beforeEach } from "vitest";

const queueAdds: unknown[][] = [];
vi.mock("@platform/telemetry", () => ({
  Worker: vi.fn().mockImplementation(function () {
    return { on: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
  }),
  Queue: vi.fn().mockImplementation(function () {
    return {
      add: vi.fn((...args: unknown[]) => {
        queueAdds.push(args);
        return Promise.resolve(undefined);
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));
vi.mock("./queues.js", () => ({ connection: {} }));

const mockExecute = vi.fn();
vi.mock("@platform/db", () => ({ db: { execute: mockExecute } }));

const redisSet = vi.fn().mockResolvedValue("OK");
vi.mock("@platform/redis", () => ({ getRedis: () => ({ set: redisSet }) }));

vi.mock("@platform/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const {
  measureScheduleExecutionsSize,
  runScheduleExecutionsSizeCheck,
  scheduleScheduleExecutionsSizeCheck,
  SCHEDULE_EXECUTIONS_SIZE_REPORT_KEY,
} = await import("./schedule-executions-size.js");
const { logger } = await import("@platform/logger");

beforeEach(() => {
  mockExecute.mockReset();
  redisSet.mockClear();
  vi.mocked(logger.warn).mockClear();
  queueAdds.length = 0;
});

describe("measureScheduleExecutionsSize", () => {
  it("reads bytes and the estimated row count from the catalog row", async () => {
    mockExecute.mockResolvedValue([
      { bytes: "10737418241", estimated_rows: "50000001" },
    ]);

    await expect(measureScheduleExecutionsSize()).resolves.toEqual({
      bytes: 10737418241,
      rows: 50000001,
    });
  });

  it("reports the rows as unknown while Postgres has not analyzed the table (reltuples is -1)", async () => {
    mockExecute.mockResolvedValue([{ bytes: "8192", estimated_rows: "-1" }]);

    await expect(measureScheduleExecutionsSize()).resolves.toEqual({
      bytes: 8192,
      rows: null,
    });
  });

  it("reports an empty analyzed table as zero rows, not unknown", async () => {
    mockExecute.mockResolvedValue([{ bytes: "8192", estimated_rows: "0" }]);

    await expect(measureScheduleExecutionsSize()).resolves.toEqual({
      bytes: 8192,
      rows: 0,
    });
  });

  it("reports no measurement when the table is not in the catalog", async () => {
    mockExecute.mockResolvedValue([]);

    await expect(measureScheduleExecutionsSize()).resolves.toBeNull();
  });
});

describe("runScheduleExecutionsSizeCheck", () => {
  it("stores the measurement for the gauges, expiring after a few missed runs", async () => {
    mockExecute.mockResolvedValue([
      { bytes: "123456", estimated_rows: "1000" },
    ]);

    await runScheduleExecutionsSizeCheck(new Date("2026-12-04T10:00:00Z"));

    expect(redisSet).toHaveBeenCalledTimes(1);
    const [key, value, mode, ttl] = redisSet.mock.calls[0] as [
      string,
      string,
      string,
      number,
    ];
    // The telemetry gauges read this literal key (packages/telemetry/src/metrics.ts).
    expect(SCHEDULE_EXECUTIONS_SIZE_REPORT_KEY).toBe(
      "ops:schedule-executions-size:report",
    );
    expect(key).toBe(SCHEDULE_EXECUTIONS_SIZE_REPORT_KEY);
    expect(JSON.parse(value)).toEqual({
      measuredAt: "2026-12-04T10:00:00.000Z",
      bytes: 123456,
      rows: 1000,
    });
    expect(mode).toBe("EX");
    expect(ttl).toBe(6 * 60 * 60);
  });

  it("logs a warning and stores nothing when the table is not in the catalog", async () => {
    mockExecute.mockResolvedValue([]);

    await expect(runScheduleExecutionsSizeCheck()).resolves.toBeNull();

    expect(redisSet).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("stores nothing when the measurement fails", async () => {
    mockExecute.mockRejectedValue(new Error("connection refused"));

    await expect(runScheduleExecutionsSizeCheck()).rejects.toThrow(
      "connection refused",
    );
    expect(redisSet).not.toHaveBeenCalled();
  });
});

describe("scheduleScheduleExecutionsSizeCheck", () => {
  it("schedules an hourly job and one run at worker start", async () => {
    await scheduleScheduleExecutionsSizeCheck();

    expect(queueAdds).toHaveLength(2);
    expect(queueAdds[0]?.[2]).toMatchObject({
      repeat: { pattern: "0 * * * *" },
      jobId: "schedule-executions-size-recurring",
    });
    expect(queueAdds[1]?.[0]).toBe("check-on-start");
  });
});
