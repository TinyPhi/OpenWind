import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const {
  mockAddQueue,
  mockGetJob,
  mockCount,
  mockLogger,
  mockWithTenantContext,
  mockListSweepTenants,
  mockForEachTenant,
  mockReadSelfcheck,
  mockConfirmOff,
  mockResolveMode,
  mockWriteUnreconciled,
  mockReadEntries,
  mockReadTenantCounts,
  mockEnqueueErasure,
  mockJobId,
  mockEnv,
  mockList,
  mockMarkBreached,
  mockCloseUnverified,
  mockClearFlag,
  mockWriteAudit,
  fakeTx,
} = vi.hoisted(() => ({
  mockAddQueue: vi.fn(),
  mockGetJob: vi.fn(),
  mockCount: vi.fn(),
  mockLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  mockWithTenantContext: vi.fn(),
  mockListSweepTenants: vi.fn(),
  mockForEachTenant: vi.fn(),
  mockReadSelfcheck: vi.fn(),
  mockConfirmOff: vi.fn(),
  mockResolveMode: vi.fn(),
  mockWriteUnreconciled: vi.fn(),
  mockReadEntries: vi.fn(),
  mockReadTenantCounts: vi.fn(),
  mockEnqueueErasure: vi.fn(),
  mockJobId: vi.fn(),
  mockEnv: {
    SUPERSET_DEPLOYMENT: "on" as "on" | "off",
    SUPERSET_OAUTH_CLIENT_ID: "client-id" as string | undefined,
  },
  mockList: vi.fn(),
  mockMarkBreached: vi.fn(),
  mockCloseUnverified: vi.fn(),
  mockClearFlag: vi.fn(),
  mockWriteAudit: vi.fn(),
  fakeTx: { tx: true },
}));

vi.mock("@platform/telemetry", () => ({
  Worker: class {
    on = vi.fn();
    close = vi.fn().mockResolvedValue(undefined);
  },
  Queue: class {
    add = mockAddQueue;
    close = vi.fn().mockResolvedValue(undefined);
  },
  supersetErasureTotal: {
    add: mockCount,
  },
}));

vi.mock("@platform/config", () => ({
  env: mockEnv,
  supersetErasureMode: (e: typeof mockEnv) =>
    e.SUPERSET_DEPLOYMENT === "off"
      ? "off"
      : e.SUPERSET_OAUTH_CLIENT_ID
        ? "full"
        : "cache-only",
}));

vi.mock("@platform/logger", () => ({
  logger: mockLogger,
}));

vi.mock("@platform/audit", () => ({
  writeAuditEntry: mockWriteAudit,
}));

vi.mock("@platform/db", () => ({
  withTenantContext: mockWithTenantContext,
  listOwedSupersetErasureRequests: mockList,
  markSupersetErasureRequestsBreached: mockMarkBreached,
  closeUnverifiedSupersetErasureRequests: mockCloseUnverified,
  clearSupersetErasureUnverifiedFlag: mockClearFlag,
}));

vi.mock("@platform/redis", () => ({
  readSupersetSelfcheck: mockReadSelfcheck,
  resolveSupersetErasureMode: mockResolveMode,
  writeSupersetUnreconciled: mockWriteUnreconciled,
  readSupersetUnreconciledEntries: mockReadEntries,
  readSupersetUnreconciledTenantCounts: mockReadTenantCounts,
}));

vi.mock("./queues.js", () => ({
  connection: {},
  supersetErasureQueue: {
    getJob: mockGetJob,
  },
}));

vi.mock("./superset-erasure.js", () => ({
  enqueueSupersetErasure: mockEnqueueErasure,
  supersetErasureJobId: mockJobId,
}));

vi.mock("./superset-selfcheck-probe.js", () => ({
  confirmStage2Off: mockConfirmOff,
}));

vi.mock("./tenant-sweep.js", () => ({
  listSweepTenants: mockListSweepTenants,
  forEachTenant: mockForEachTenant,
}));

vi.mock("./superset-erasure-failed-cleanup.js", () => ({
  cleanSupersetErasureFinishedJobs: vi.fn().mockResolvedValue(0),
}));

const {
  reconcileTenantSupersetErasure,
  runSupersetErasureReconcile,
  scheduleSupersetErasureReconcile,
  stopSupersetErasureReconcileWorker,
  RECONCILE_REPEAT_JOB_ID,
  RECONCILE_START_JOB_ID,
  BATCH_LIMIT,
  BREACH_AFTER_DAYS,
  CONFIRMED_OFF_MARGIN_MS,
} = await import("./superset-erasure-reconcile.js");

const TENANT_1 = "aaaaaaaa-1111-4000-a000-000000000001";
const TENANT_2 = "bbbbbbbb-2222-4000-b000-000000000002";
const SUBJECT = "393014043322875906";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date("2026-12-02T12:00:00Z");
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

interface Req {
  id: string;
  kind: "user" | "tenant";
  subject: string | null;
  subjectHash: string | null;
  requestedAt: Date;
  state: "open" | "failed";
  breachedAt: Date | null;
}

function req(overrides: Partial<Req> = {}): Req {
  return {
    id: "req-1",
    kind: "user",
    subject: SUBJECT,
    subjectHash: "hash-1",
    requestedAt: ago(2 * HOUR),
    state: "open",
    breachedAt: null,
    ...overrides,
  };
}

/** What the table holds for every tenant swept: the list helper filters by state and honours the limit. */
function mockDbRows(rows: Req[]): void {
  mockList.mockImplementation(
    async (_tx: unknown, input: { state: "open" | "failed"; limit: number }) =>
      rows.filter((r) => r.state === input.state).slice(0, input.limit),
  );
}

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.SUPERSET_DEPLOYMENT = "on";
  mockEnv.SUPERSET_OAUTH_CLIENT_ID = "client-id";
  mockResolveMode.mockReturnValue({
    mode: "full",
    verified: true,
    overridden: false,
  });
  mockReadSelfcheck.mockResolvedValue(null);
  mockConfirmOff.mockResolvedValue(null);
  mockListSweepTenants.mockResolvedValue([
    { id: TENANT_1, trialEndsAt: null },
    { id: TENANT_2, trialEndsAt: null },
  ]);
  mockWithTenantContext.mockImplementation(
    (_t: string, fn: (tx: typeof fakeTx) => unknown) => fn(fakeTx),
  );
  mockForEachTenant.mockImplementation(
    async (
      _sweep: string,
      tenantIds: string[],
      fn: (id: string) => Promise<unknown>,
    ) => {
      const results = new Map();
      for (const id of tenantIds) {
        results.set(id, await fn(id));
      }
      return { results, failedTenantIds: [] };
    },
  );
  mockGetJob.mockResolvedValue(undefined);
  mockJobId.mockReturnValue(`job-${SUBJECT}`);
  mockEnqueueErasure.mockResolvedValue(true);
  mockWriteUnreconciled.mockResolvedValue(undefined);
  mockReadEntries.mockResolvedValue(null);
  mockReadTenantCounts.mockResolvedValue(null);
  mockWriteAudit.mockResolvedValue(undefined);
  mockMarkBreached.mockImplementation(
    async (_tx: unknown, input: { ids: string[] }) =>
      input.ids.map((id) => req({ id })),
  );
  mockCloseUnverified.mockResolvedValue([]);
  mockClearFlag.mockResolvedValue(0);
  mockDbRows([]);
});

describe("runSupersetErasureReconcile: which mode does what (#1217)", () => {
  it("includes tenants in their deletion grace period, so their open erasures stay monitored (#1195)", async () => {
    await runSupersetErasureReconcile();
    expect(mockListSweepTenants).toHaveBeenCalledWith({
      includeDeleted: true,
    });
  });

  it("in mode full sweeps every tenant, re-queues, and writes the total older than 1h to Redis", async () => {
    mockDbRows([req({ requestedAt: ago(2 * HOUR) })]);

    const summary = await runSupersetErasureReconcile();

    expect(summary).toMatchObject({ tenantCount: 2, totalReconciled: 2 });
    expect(mockEnqueueErasure).toHaveBeenCalledTimes(2);
    expect(mockWriteUnreconciled).toHaveBeenCalledWith(
      2,
      [
        {
          tenantId: TENANT_1,
          subjectHash: "hash-1",
          createdAt: ago(2 * HOUR).getTime(),
        },
        {
          tenantId: TENANT_2,
          subjectHash: "hash-1",
          createdAt: ago(2 * HOUR).getTime(),
        },
      ],
      { [TENANT_1]: 1, [TENANT_2]: 1 },
    );
    expect(mockCloseUnverified).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.objectContaining({ tenantCount: 2, failedTenants: 0 }),
      "superset-erasure-reconcile: sweep complete",
    );
  });

  it.each([
    ["the operator's off", { mode: "off", verified: true }],
    [
      "cache-only that Superset has not confirmed",
      { mode: "cache-only", verified: false },
    ],
  ] as const)(
    "with %s it still reads and publishes what is owed, but re-queues and closes nothing",
    async (_label, resolved) => {
      mockResolveMode.mockReturnValue({ ...resolved, overridden: false });
      mockDbRows([req({ requestedAt: ago(9 * DAY) })]);

      const summary = await runSupersetErasureReconcile();

      expect(summary).toMatchObject({ totalReconciled: 0 });
      expect(mockEnqueueErasure).not.toHaveBeenCalled();
      expect(mockCloseUnverified).not.toHaveBeenCalled();
      expect(mockWriteUnreconciled).toHaveBeenCalledWith(
        2,
        expect.arrayContaining([
          expect.objectContaining({ createdAt: ago(9 * DAY).getTime() }),
        ]),
        { [TENANT_1]: 1, [TENANT_2]: 1 },
      );
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ pendingErasures: 2 }),
        expect.stringContaining("retries are paused"),
      );
    },
  );

  it("does not warn when mode is not full and nothing is owed", async () => {
    mockResolveMode.mockReturnValue({
      mode: "off",
      verified: true,
      overridden: false,
    });
    await runSupersetErasureReconcile();
    expect(mockWriteUnreconciled).toHaveBeenCalledWith(0, [], {});
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  describe("when Superset itself reports Stage 2 off (#1217)", () => {
    const checkedAt = ago(5 * 60 * 1000).getTime();
    const confirmedOff = (
      check: Partial<{ outcome: string; stage2: boolean | null }> = {},
    ): void => {
      mockResolveMode.mockReturnValue({
        mode: "cache-only",
        verified: true,
        overridden: false,
      });
      mockReadSelfcheck.mockResolvedValue({
        checkedAt,
        outcome: "ok",
        stage2: false,
        mismatch: false,
        ...check,
      });
      mockConfirmOff.mockResolvedValue(checkedAt);
    };

    it("closes the requests opened while unverified, in every tenant, with the check time less the skew margin", async () => {
      confirmedOff();
      mockCloseUnverified.mockResolvedValue([
        { id: "r1", kind: "user", subjectHash: "hash-1" },
      ]);

      await runSupersetErasureReconcile();

      expect(mockCloseUnverified).toHaveBeenCalledTimes(2);
      for (const call of mockCloseUnverified.mock.calls) {
        expect(call[1]).toMatchObject({
          erasedAt: new Date(checkedAt - CONFIRMED_OFF_MARGIN_MS),
          summary: {
            closedBy: "sweep",
            reason: "stage2_confirmed_off",
            outcome: "ok",
            checkedAt: new Date(checkedAt).toISOString(),
          },
        });
      }
      expect(mockEnqueueErasure).not.toHaveBeenCalled();
      expect(mockCount).toHaveBeenCalledWith(1, { outcome: "not_owed" });
      expect(mockCount).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["a check that is not ok", { outcome: "smoke_failed" }],
      ["a check with no answer about Stage 2", { stage2: null }],
    ])("closes nothing on %s", async (_label, check) => {
      confirmedOff(check);
      await runSupersetErasureReconcile();
      expect(mockCloseUnverified).not.toHaveBeenCalled();
    });

    it("closes nothing when the stored check says Stage 2 is off but Superset does not confirm it now (a planted or stale value, #1231)", async () => {
      confirmedOff();
      mockConfirmOff.mockResolvedValue(null);

      await runSupersetErasureReconcile();

      expect(mockConfirmOff).toHaveBeenCalledTimes(1);
      expect(mockCloseUnverified).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledWith(
        {},
        expect.stringContaining("did not confirm it just now"),
      );
    });

    it("takes the time of the live check, not the stored one, for the close (#1231)", async () => {
      confirmedOff();
      const liveAt = checkedAt + 60_000;
      mockConfirmOff.mockResolvedValue(liveAt);
      mockCloseUnverified.mockResolvedValue([]);

      await runSupersetErasureReconcile();

      for (const call of mockCloseUnverified.mock.calls) {
        expect(call[1]).toMatchObject({
          erasedAt: new Date(liveAt - CONFIRMED_OFF_MARGIN_MS),
          summary: { checkedAt: new Date(liveAt).toISOString() },
        });
      }
    });

    it("does not ask Superset when the stored check is not one that could close anything", async () => {
      confirmedOff({ outcome: "smoke_failed" });
      await runSupersetErasureReconcile();
      expect(mockConfirmOff).not.toHaveBeenCalled();
    });

    it("closes nothing when this service is in mode full, even if the check says Stage 2 is off", async () => {
      mockResolveMode.mockReturnValue({
        mode: "full",
        verified: true,
        overridden: false,
      });
      mockReadSelfcheck.mockResolvedValue({
        checkedAt,
        outcome: "ok",
        stage2: false,
        mismatch: true,
      });
      await runSupersetErasureReconcile();
      expect(mockCloseUnverified).not.toHaveBeenCalled();
    });
  });

  it("passes force when Superset reports Stage 2 on although this service says otherwise", async () => {
    mockResolveMode.mockReturnValue({
      mode: "full",
      verified: true,
      overridden: true,
    });
    mockDbRows([req()]);
    await runSupersetErasureReconcile();
    expect(mockEnqueueErasure).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "user" }),
      { force: true },
    );
  });
});

describe("reconcileTenantSupersetErasure (#1217)", () => {
  it("re-enqueues an open user request using the subject on the row, and bumps the counter", async () => {
    mockDbRows([req()]);

    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);

    expect(result.reconciled).toBe(1);
    expect(mockEnqueueErasure).toHaveBeenCalledWith(
      { kind: "user", tenantId: TENANT_1, subject: SUBJECT },
      {},
    );
    expect(mockCount).toHaveBeenCalledWith(1, { outcome: "reconciled" });
  });

  it("re-enqueues an open tenant request", async () => {
    mockDbRows([req({ kind: "tenant", subject: null, subjectHash: null })]);
    mockJobId.mockReturnValue("job-tenant");

    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);

    expect(result.reconciled).toBe(1);
    expect(mockEnqueueErasure).toHaveBeenCalledWith(
      { kind: "tenant", tenantId: TENANT_1 },
      {},
    );
    // A tenant request is listed under the tenant id.
    expect(result.entries[0]).toMatchObject({ subjectHash: TENANT_1 });
  });

  it("re-queues nothing when asked not to, but still lists what is owed", async () => {
    mockDbRows([req()]);
    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW, {
      requeue: false,
    });
    expect(mockEnqueueErasure).not.toHaveBeenCalled();
    expect(result).toMatchObject({ reconciled: 0, olderThan1h: 1 });
  });

  it("passes force when mode is overridden by the Superset self-check", async () => {
    mockDbRows([req()]);
    await reconcileTenantSupersetErasure(TENANT_1, NOW, { force: true });
    expect(mockEnqueueErasure).toHaveBeenCalledWith(expect.anything(), {
      force: true,
    });
  });

  it("skips re-enqueuing when the job is already active or waiting", async () => {
    mockDbRows([req()]);
    mockGetJob.mockResolvedValue({ getState: async () => "active" });
    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockEnqueueErasure).not.toHaveBeenCalled();
    expect(result.reconciled).toBe(0);
  });

  it("re-enqueues when the previous job had failed or completed", async () => {
    mockDbRows([req()]);
    for (const state of ["failed", "completed"]) {
      mockEnqueueErasure.mockClear();
      mockGetJob.mockResolvedValue({ getState: async () => state });
      await reconcileTenantSupersetErasure(TENANT_1, NOW);
      expect(mockEnqueueErasure).toHaveBeenCalledTimes(1);
    }
  });

  it("does not count a request as reconciled when enqueue returns false", async () => {
    mockDbRows([req()]);
    mockEnqueueErasure.mockResolvedValue(false);
    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(result.reconciled).toBe(0);
    expect(mockCount).not.toHaveBeenCalled();
  });

  it("skips a user request that somehow has no subject", async () => {
    mockDbRows([req({ subject: null })]);
    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockEnqueueErasure).not.toHaveBeenCalled();
    expect(result.reconciled).toBe(0);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "req-1" }),
      expect.stringContaining("no subject"),
    );
  });
});

describe("monitoring what stays open (#1217)", () => {
  it("lists a request at any age: day 29, 91 and 200 are all counted, oldest first, and still retried", async () => {
    mockDbRows([
      req({ id: "d29", subjectHash: "h29", requestedAt: ago(29 * DAY) }),
      req({ id: "d200", subjectHash: "h200", requestedAt: ago(200 * DAY) }),
      req({ id: "d91", subjectHash: "h91", requestedAt: ago(91 * DAY) }),
    ]);

    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);

    expect(result.olderThan1h).toBe(3);
    expect(result.entries.map((e) => e.subjectHash)).toEqual([
      "h200",
      "h91",
      "h29",
    ]);
    expect(result.entries[0]?.createdAt).toBe(ago(200 * DAY).getTime());
    expect(result.reconciled).toBe(3);
  });

  it("reads open and failed requests separately, each with the batch limit", async () => {
    await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockList.mock.calls.map((c) => c[1])).toEqual([
      { tenantId: TENANT_1, state: "open", limit: BATCH_LIMIT },
      { tenantId: TENANT_1, state: "failed", limit: BATCH_LIMIT },
    ]);
    mockList.mockClear();
    await reconcileTenantSupersetErasure(TENANT_1, NOW, { batchLimit: 7 });
    expect(mockList.mock.calls.every((c) => c[1].limit === 7)).toBe(true);
  });

  it("warns when the batch limit is reached, for either state", async () => {
    mockDbRows([req({ id: "a" }), req({ id: "b", subjectHash: "h2" })]);
    await reconcileTenantSupersetErasure(TENANT_1, NOW, { batchLimit: 2 });
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ state: "open", batchLimit: 2 }),
      expect.stringContaining("batch limit reached"),
    );
  });

  it("keeps a failed request in the entries but never re-enqueues it", async () => {
    mockDbRows([req({ state: "failed", requestedAt: ago(10 * DAY) })]);
    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(result).toMatchObject({ olderThan1h: 1, reconciled: 0 });
    expect(mockEnqueueErasure).not.toHaveBeenCalled();
  });

  it("does not list a request younger than an hour, which is still in flight", async () => {
    mockDbRows([req({ requestedAt: ago(30 * 60 * 1000) })]);
    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(result.olderThan1h).toBe(0);
    expect(result.entries).toEqual([]);
    expect(mockEnqueueErasure).toHaveBeenCalledTimes(1);
  });
});

describe("the 30-day breach record (#1217)", () => {
  it("stamps and audits each request past the target that has no record yet, in one transaction", async () => {
    const oldRow = req({
      id: "old",
      subjectHash: "h-old",
      requestedAt: ago(45 * DAY),
    });
    mockMarkBreached.mockResolvedValueOnce([oldRow]);
    mockDbRows([
      oldRow,
      req({
        id: "done",
        subjectHash: "h-done",
        requestedAt: ago(50 * DAY),
        breachedAt: ago(15 * DAY),
      }),
      req({ id: "young", subjectHash: "h-young", requestedAt: ago(10 * DAY) }),
    ]);

    await reconcileTenantSupersetErasure(TENANT_1, NOW);

    expect(mockMarkBreached).toHaveBeenCalledTimes(1);
    expect(mockMarkBreached.mock.calls[0]?.[1]).toMatchObject({
      tenantId: TENANT_1,
      ids: ["old"],
      breachedAt: NOW,
    });
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit.mock.calls[0]?.[0]).toBe(fakeTx);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      tenantId: TENANT_1,
      actorType: "system",
      resourceType: "user",
      resourceId: "h-old",
      action: "superset_erasure.breached",
      metadata: {
        requestId: "old",
        kind: "user",
        targetDays: BREACH_AFTER_DAYS,
        ageDays: 45,
        terminalFailed: false,
      },
    });
    expect(mockCount).toHaveBeenCalledWith(1, { outcome: "breached" });
  });

  it("audits only the requests this call stamped, so two overlapping sweeps do not write it twice", async () => {
    mockDbRows([req({ id: "a", requestedAt: ago(40 * DAY) })]);
    mockMarkBreached.mockResolvedValueOnce([]);
    await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockWriteAudit).not.toHaveBeenCalled();
    expect(mockCount).not.toHaveBeenCalledWith(1, { outcome: "breached" });
  });

  it("records a tenant request under the tenant id and a failed one as terminally failed", async () => {
    mockDbRows([
      req({
        id: "t",
        kind: "tenant",
        subject: null,
        subjectHash: null,
        state: "failed",
        requestedAt: ago(40 * DAY),
      }),
    ]);
    mockMarkBreached.mockResolvedValueOnce([
      req({
        id: "t",
        kind: "tenant",
        subject: null,
        subjectHash: null,
        state: "failed",
        requestedAt: ago(40 * DAY),
      }),
    ]);
    await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      resourceType: "tenant",
      resourceId: TENANT_1,
      metadata: { kind: "tenant", terminalFailed: true },
    });
  });

  it("asks for nothing when every request already has its record", async () => {
    mockDbRows([req({ requestedAt: ago(40 * DAY), breachedAt: ago(5 * DAY) })]);
    await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockMarkBreached).not.toHaveBeenCalled();
  });

  it("logs a failure to record it and still re-queues the erasure", async () => {
    mockDbRows([req({ requestedAt: ago(40 * DAY) })]);
    mockMarkBreached.mockRejectedValueOnce(new Error("db down"));
    const result = await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.stringContaining("db down") }),
      expect.stringContaining("could not record breached"),
    );
    expect(result.reconciled).toBe(1);
  });
});

describe("clearing the unverified flag once Superset is expected to hold the accounts (#1217)", () => {
  it("clears it before reading and re-queueing in mode full", async () => {
    mockDbRows([req()]);
    await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockClearFlag).toHaveBeenCalledTimes(1);
    expect(mockClearFlag.mock.calls[0]?.[1]).toEqual({ tenantId: TENANT_1 });
    expect(mockClearFlag.mock.invocationCallOrder[0]).toBeLessThan(
      mockList.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("does not clear it when nothing is re-queued (unverified or off), or the close would have nothing to close", async () => {
    await reconcileTenantSupersetErasure(TENANT_1, NOW, { requeue: false });
    expect(mockClearFlag).not.toHaveBeenCalled();
  });

  it("does not clear it in the confirmed-off sweep either", async () => {
    await reconcileTenantSupersetErasure(TENANT_1, NOW, {
      requeue: false,
      confirmedOff: { checkedAt: ago(HOUR), outcome: "ok" },
    });
    expect(mockClearFlag).not.toHaveBeenCalled();
  });
});

describe("the confirmed-off close (#1217)", () => {
  const check = { checkedAt: ago(HOUR), outcome: "ok" };

  it("closes before it reads, so the snapshot never counts what was just closed", async () => {
    mockCloseUnverified.mockResolvedValue([
      { id: "a", kind: "user", subjectHash: "hash-a" },
      { id: "b", kind: "tenant", subjectHash: null },
    ]);
    await reconcileTenantSupersetErasure(TENANT_1, NOW, {
      requeue: false,
      confirmedOff: check,
    });
    expect(mockCloseUnverified).toHaveBeenCalledTimes(1);
    expect(mockCloseUnverified.mock.calls[0]?.[1]).toMatchObject({
      tenantId: TENANT_1,
      erasedAt: new Date(check.checkedAt.getTime() - CONFIRMED_OFF_MARGIN_MS),
      completedAt: NOW,
      limit: BATCH_LIMIT,
    });
    expect(mockCloseUnverified.mock.invocationCallOrder[0]).toBeLessThan(
      mockList.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mockCount).toHaveBeenCalledTimes(1);
    expect(mockCount).toHaveBeenCalledWith(2, { outcome: "not_owed" });
  });

  it("writes one superset_erasure.not_owed audit row per closed request, naming the hash and the check, in the same transaction", async () => {
    mockCloseUnverified.mockResolvedValue([
      { id: "a", kind: "user", subjectHash: "hash-a" },
      { id: "b", kind: "tenant", subjectHash: null },
    ]);
    await reconcileTenantSupersetErasure(TENANT_1, NOW, {
      requeue: false,
      confirmedOff: check,
    });
    expect(mockWriteAudit).toHaveBeenCalledTimes(2);
    expect(mockWriteAudit.mock.calls[0]?.[0]).toBe(fakeTx);
    expect(mockCloseUnverified.mock.calls[0]?.[0]).toBe(fakeTx);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      tenantId: TENANT_1,
      actorType: "system",
      resourceType: "user",
      resourceId: "hash-a",
      action: "superset_erasure.not_owed",
      metadata: {
        requestId: "a",
        kind: "user",
        reason: "stage2_confirmed_off",
        checkedAt: check.checkedAt.toISOString(),
        outcome: "ok",
      },
    });
    // A tenant request is recorded under the tenant id.
    expect(mockWriteAudit.mock.calls[1]?.[1]).toMatchObject({
      resourceType: "tenant",
      resourceId: TENANT_1,
    });
    expect(JSON.stringify(mockWriteAudit.mock.calls)).not.toContain(SUBJECT);
  });

  it("writes no audit row and counts nothing when nothing was closed", async () => {
    await reconcileTenantSupersetErasure(TENANT_1, NOW, {
      confirmedOff: check,
    });
    expect(mockWriteAudit).not.toHaveBeenCalled();
    expect(mockCount).not.toHaveBeenCalledWith(1, { outcome: "not_owed" });
  });

  it("closes nothing without a confirmation", async () => {
    await reconcileTenantSupersetErasure(TENANT_1, NOW);
    expect(mockCloseUnverified).not.toHaveBeenCalled();
  });

  it("fails the tenant's sweep when the close fails, so its previous snapshot is kept", async () => {
    mockCloseUnverified.mockRejectedValueOnce(new Error("db down"));
    await expect(
      reconcileTenantSupersetErasure(TENANT_1, NOW, { confirmedOff: check }),
    ).rejects.toThrow("db down");
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe("a sweep with a failed tenant (#1141)", () => {
  const created = 1_700_000_000_000;

  function failTenant2() {
    mockForEachTenant.mockImplementation(
      async (
        _sweep: string,
        tenantIds: string[],
        fn: (id: string) => Promise<unknown>,
      ) => {
        const results = new Map();
        const failedTenantIds: string[] = [];
        for (const id of tenantIds) {
          if (id === TENANT_2) failedTenantIds.push(id);
          else results.set(id, await fn(id));
        }
        return { results, failedTenantIds };
      },
    );
  }

  it("keeps the failed tenant's previous entries and counts them", async () => {
    failTenant2();
    mockReadEntries.mockResolvedValue([
      { tenantId: TENANT_2, subjectHash: "kept-1", createdAt: created },
      { tenantId: TENANT_2, subjectHash: "kept-2", createdAt: created + 1 },
      { tenantId: TENANT_1, subjectHash: "other", createdAt: created },
    ]);
    mockDbRows([]);

    await runSupersetErasureReconcile();

    expect(mockWriteUnreconciled).toHaveBeenCalledWith(
      2,
      [
        { tenantId: TENANT_2, subjectHash: "kept-1", createdAt: created },
        { tenantId: TENANT_2, subjectHash: "kept-2", createdAt: created + 1 },
      ],
      { [TENANT_2]: 2 },
    );
  });

  it("carries the failed tenant's own previous count, not the stored list's length (the list is capped)", async () => {
    failTenant2();
    mockReadEntries.mockResolvedValue([
      { tenantId: TENANT_2, subjectHash: "kept-1", createdAt: created },
    ]);
    mockReadTenantCounts.mockResolvedValue({ [TENANT_2]: 450 });
    mockDbRows([]);

    await runSupersetErasureReconcile();

    expect(mockWriteUnreconciled).toHaveBeenCalledWith(
      450,
      [{ tenantId: TENANT_2, subjectHash: "kept-1", createdAt: created }],
      { [TENANT_2]: 450 },
    );
  });

  // #1195 G-N5: the old global floor, max(current + carried, previous total), could never go down
  // while any tenant kept failing, so completions in healthy tenants were never reflected.
  it("lets completions in healthy tenants lower the total while another tenant keeps failing", async () => {
    failTenant2();
    mockReadEntries.mockResolvedValue([
      { tenantId: TENANT_2, subjectHash: "kept-1", createdAt: created },
    ]);
    // Last sweep: tenant 1 had 5 open, tenant 2 had 3. Tenant 1 has since finished all of them.
    mockReadTenantCounts.mockResolvedValue({ [TENANT_1]: 5, [TENANT_2]: 3 });
    mockDbRows([]);

    await runSupersetErasureReconcile();

    expect(mockWriteUnreconciled).toHaveBeenCalledWith(
      3,
      [{ tenantId: TENANT_2, subjectHash: "kept-1", createdAt: created }],
      { [TENANT_2]: 3 },
    );
  });

  it("carries nothing for a failed tenant that had nothing open", async () => {
    failTenant2();
    mockReadEntries.mockResolvedValue([]);
    mockReadTenantCounts.mockResolvedValue({ [TENANT_1]: 2 });
    mockDbRows([]);

    await runSupersetErasureReconcile();

    expect(mockWriteUnreconciled).toHaveBeenCalledWith(0, [], {});
  });

  it("publishes nothing when a tenant failed and there is no previous snapshot to carry", async () => {
    failTenant2();
    mockReadEntries.mockResolvedValue(null);
    mockDbRows([]);

    const summary = await runSupersetErasureReconcile();

    expect(mockWriteUnreconciled).not.toHaveBeenCalled();
    expect(summary.failedTenantCount).toBe(1);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ failedTenants: 1 }),
      expect.stringContaining("no previous snapshot"),
    );
  });

  it("does not read the previous snapshot when every tenant was swept", async () => {
    mockDbRows([]);
    await runSupersetErasureReconcile();
    expect(mockReadEntries).not.toHaveBeenCalled();
  });
});

describe("scheduleSupersetErasureReconcile & stop", () => {
  it("schedules recurring 5m job and startup job", async () => {
    await scheduleSupersetErasureReconcile();
    expect(mockAddQueue).toHaveBeenCalledWith(
      "reconcile",
      {},
      {
        repeat: { pattern: "*/5 * * * *" },
        jobId: RECONCILE_REPEAT_JOB_ID,
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );
    expect(mockAddQueue).toHaveBeenCalledWith(
      "reconcile-on-start",
      {},
      {
        jobId: RECONCILE_START_JOB_ID,
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );
  });

  it("stops worker gracefully", async () => {
    await expect(stopSupersetErasureReconcileWorker()).resolves.toBeUndefined();
  });
});
