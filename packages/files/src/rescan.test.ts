import { describe, it, expect, vi, beforeEach } from "vitest";

const dbTransaction = vi.fn();
const { mockEnv, mockIsTenantActive, mockQueueAdd } = vi.hoisted(() => ({
  mockEnv: { SKIP_AV_SCAN: true },
  mockIsTenantActive: vi.fn(),
  mockQueueAdd: vi.fn(),
}));
vi.mock("@platform/config", () => ({ env: mockEnv }));
vi.mock("@platform/db", () => ({
  files: {},
  isTenantActive: (...args: unknown[]) => mockIsTenantActive(...args),
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@platform/telemetry", () => ({
  Queue: class {
    add = (...args: unknown[]) => mockQueueAdd(...args);
    close = vi.fn();
  },
}));
vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
}));

const { requeueUnscannedFiles, RESCAN_JOB_DELAY_MS } =
  await import("./rescan.js");

const TENANT = "aaaaaaaa-1353-4000-a000-000000000001";

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.SKIP_AV_SCAN = true;
  mockIsTenantActive.mockResolvedValue(true);
});

describe("requeueUnscannedFiles while scanning is skipped (#1353)", () => {
  it("refuses, and touches neither the database nor the queue", async () => {
    await expect(
      requeueUnscannedFiles(
        { transaction: dbTransaction } as never,
        {} as never,
        TENANT,
      ),
    ).rejects.toMatchObject({ code: "SCAN_DISABLED" });
    expect(dbTransaction).not.toHaveBeenCalled();
  });
});

describe("requeueUnscannedFiles for a tenant that is not active (#1359 review)", () => {
  it("refuses before moving any file, because the worker skips scan jobs of such a tenant", async () => {
    mockEnv.SKIP_AV_SCAN = false;
    mockIsTenantActive.mockResolvedValue(false);
    await expect(
      requeueUnscannedFiles(
        { transaction: dbTransaction } as never,
        {} as never,
        TENANT,
      ),
    ).rejects.toMatchObject({ code: "TENANT_INACTIVE" });
    expect(mockIsTenantActive).toHaveBeenCalledWith(TENANT);
    expect(dbTransaction).not.toHaveBeenCalled();
  });
});

// #1361 item 4: the job is queued BEFORE the file moves to `pending`, so a process killed between the two leaves an
// `unscanned` file for the next run instead of a `pending` file with no job (which the cleanup deletes after 24 h).
describe("requeueUnscannedFiles queues the job before it moves the file (#1361)", () => {
  const events: string[] = [];
  const jobRemove = vi.fn();
  let candidates: { id: string; storageKey: string }[] = [];
  let moveResults: ({ id: string }[] | Error)[] = [];

  /** A transaction that answers the three statements the function makes: read candidates, move a file, count. */
  function fakeTx(): unknown {
    return {
      execute: vi.fn().mockResolvedValue(undefined),
      select: vi.fn(() => {
        const chain: Record<string, unknown> = {};
        chain["from"] = () => chain;
        chain["where"] = () => chain;
        chain["orderBy"] = () => chain;
        chain["limit"] = () => Promise.resolve(candidates);
        chain["then"] = (resolve: (rows: unknown[]) => void) =>
          resolve([{ n: 0 }]);
        return chain;
      }),
      update: vi.fn(() => ({
        set: (values: { scanStatus: string }) => ({
          where: () => ({
            returning: () => {
              events.push(`move:${values.scanStatus}`);
              const next = moveResults.shift() ?? [{ id: "moved" }];
              return next instanceof Error
                ? Promise.reject(next)
                : Promise.resolve(next);
            },
            then: (resolve: () => void) => {
              events.push(`move:${values.scanStatus}`);
              resolve();
            },
          }),
        }),
      })),
    };
  }

  const run = (opts: { signal?: AbortSignal } = {}) =>
    requeueUnscannedFiles(
      {
        transaction: (fn: (tx: unknown) => unknown) => fn(fakeTx()),
      } as never,
      {} as never,
      TENANT,
      opts,
    );

  beforeEach(() => {
    mockEnv.SKIP_AV_SCAN = false;
    mockIsTenantActive.mockResolvedValue(true);
    events.length = 0;
    jobRemove.mockReset().mockResolvedValue(undefined);
    candidates = [
      { id: "f1", storageKey: "k/f1" },
      { id: "f2", storageKey: "k/f2" },
    ];
    moveResults = [];
    mockQueueAdd
      .mockReset()
      .mockImplementation((_n: string, data: { fileId: string }) => {
        events.push(`add:${data.fileId}`);
        return Promise.resolve({ remove: jobRemove });
      });
  });

  it("adds each file's job, delayed, before it moves that file to pending", async () => {
    const result = await run();

    expect(events).toEqual([
      "add:f1",
      "move:pending",
      "add:f2",
      "move:pending",
    ]);
    expect(result).toMatchObject({ queued: 2, failed: 0 });
    for (const call of mockQueueAdd.mock.calls) {
      expect(call[2]).toMatchObject({ delay: RESCAN_JOB_DELAY_MS });
      expect(String((call[2] as { jobId: string }).jobId)).toMatch(
        /^av-rescan-f\d-\d+$/,
      );
    }
  });

  it("leaves the file unscanned and moves nothing when its job cannot be queued", async () => {
    mockQueueAdd.mockReset().mockRejectedValue(new Error("redis down"));

    const result = await run();

    expect(events).toEqual([]);
    expect(result).toMatchObject({ queued: 0, failed: 2 });
  });

  it("removes the job it queued when the file no longer moves (another run or a deletion won)", async () => {
    moveResults = [[], [{ id: "f2" }]];

    const result = await run();

    expect(jobRemove).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ queued: 1, failed: 0 });
  });

  it("removes the job and counts the file failed when the move itself fails, and carries on", async () => {
    moveResults = [new Error("db blip"), [{ id: "f2" }]];

    const result = await run();

    expect(jobRemove).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ queued: 1, failed: 1 });
  });

  it("stops between files when asked to, never between a job and its move", async () => {
    const stop = new AbortController();
    mockQueueAdd.mockImplementation((_n: string, data: { fileId: string }) => {
      events.push(`add:${data.fileId}`);
      stop.abort();
      return Promise.resolve({ remove: jobRemove });
    });

    await run({ signal: stop.signal });

    // The first file finished both steps before the stop was seen; the second was not started.
    expect(events).toEqual(["add:f1", "move:pending"]);
  });

  it("queues a second, immediate job when the move finished after the first job's delay had passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2031-03-12T10:00:00Z"));
      candidates = [{ id: "f1", storageKey: "k/f1" }];
      // The move "takes" longer than the delay: the clock jumps past it while the move runs.
      const result = await requeueUnscannedFiles(
        {
          transaction: (fn: (tx: unknown) => unknown) => {
            const tx = fakeTx() as { update: (...a: unknown[]) => unknown };
            return fn({
              ...tx,
              update: (...a: unknown[]) => {
                vi.setSystemTime(
                  new Date(Date.now() + RESCAN_JOB_DELAY_MS + 1000),
                );
                return tx.update(...a);
              },
            });
          },
        } as never,
        {} as never,
        TENANT,
      );

      expect(events.filter((e) => e.startsWith("add:"))).toEqual([
        "add:f1",
        "add:f1",
      ]);
      expect(mockQueueAdd.mock.calls[0]?.[2]).toMatchObject({
        delay: RESCAN_JOB_DELAY_MS,
      });
      expect(mockQueueAdd.mock.calls[1]?.[2]).not.toHaveProperty("delay");
      expect(result).toMatchObject({ queued: 1, failed: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});
