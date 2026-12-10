import { describe, it, expect, vi, beforeEach } from "vitest";

const mockExecuteTransition = vi.fn();
vi.mock("@platform/workflow-engine", () => ({
  executeTransition: (...args: unknown[]) => mockExecuteTransition(...args),
}));
vi.mock("@platform/db", () => ({ entityInstances: {} }));
vi.mock("drizzle-orm", () => ({ and: vi.fn(), eq: vi.fn() }));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../executor.js", () => ({ executeAutomationRules: vi.fn() }));

const { transitionWithLockRetry } = await import("./transition.js");

class LockedError extends Error {
  readonly code = "TRANSITION_LOCKED";
}

const REQUEST = {
  instanceId: "00000000-0000-0000-0000-000000000001",
  transitionId: "00000000-0000-0000-0000-000000000002",
  triggeredBy: "automation" as const,
  depth: 0,
};
const EVENT = { id: "ev-1" };

// Each attempt must run in its own savepoint: record what the callback was given.
const savepoints: unknown[] = [];
const db = {
  transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const savepoint = { savepoint: savepoints.length };
    savepoints.push(savepoint);
    return fn(savepoint);
  }),
};

beforeEach(() => {
  mockExecuteTransition.mockReset();
  db.transaction.mockClear();
  savepoints.length = 0;
});

describe("transitionWithLockRetry (#1347)", () => {
  it("returns the event at once when the first attempt succeeds", async () => {
    mockExecuteTransition.mockResolvedValue(EVENT);
    await expect(
      transitionWithLockRetry(db as never, "t-1", REQUEST, [0, 0, 0]),
    ).resolves.toBe(EVENT);
    expect(mockExecuteTransition).toHaveBeenCalledTimes(1);
  });

  it("retries a locked transition and returns the event once the lock is free", async () => {
    mockExecuteTransition
      .mockRejectedValueOnce(new LockedError("locked"))
      .mockRejectedValueOnce(new LockedError("locked"))
      .mockResolvedValue(EVENT);
    await expect(
      transitionWithLockRetry(db as never, "t-1", REQUEST, [0, 0, 0]),
    ).resolves.toBe(EVENT);
    expect(mockExecuteTransition).toHaveBeenCalledTimes(3);
  });

  it("runs every attempt in its own savepoint, so a failed lock does not poison the next", async () => {
    mockExecuteTransition
      .mockRejectedValueOnce(new LockedError("locked"))
      .mockResolvedValue(EVENT);
    await transitionWithLockRetry(db as never, "t-1", REQUEST, [0, 0, 0]);
    expect(db.transaction).toHaveBeenCalledTimes(2);
    expect(mockExecuteTransition.mock.calls.map((c) => c[0])).toEqual(
      savepoints,
    );
  });

  it("throws the lock error after the last retry (initial attempt plus one per delay)", async () => {
    mockExecuteTransition.mockRejectedValue(new LockedError("still locked"));
    await expect(
      transitionWithLockRetry(db as never, "t-1", REQUEST, [0, 0, 0]),
    ).rejects.toMatchObject({ code: "TRANSITION_LOCKED" });
    expect(mockExecuteTransition).toHaveBeenCalledTimes(4);
  });

  it("does not retry any other error", async () => {
    mockExecuteTransition.mockRejectedValue(new Error("TRANSITION_FORBIDDEN"));
    await expect(
      transitionWithLockRetry(db as never, "t-1", REQUEST, [0, 0, 0]),
    ).rejects.toThrow("TRANSITION_FORBIDDEN");
    expect(mockExecuteTransition).toHaveBeenCalledTimes(1);
  });

  it("waits the configured delay before each retry", async () => {
    vi.useFakeTimers();
    try {
      mockExecuteTransition
        .mockRejectedValueOnce(new LockedError("locked"))
        .mockResolvedValue(EVENT);
      const work = transitionWithLockRetry(db as never, "t-1", REQUEST, [500]);
      await vi.advanceTimersByTimeAsync(499);
      expect(mockExecuteTransition).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(work).resolves.toBe(EVENT);
      expect(mockExecuteTransition).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
