import type * as RedisModule from "@platform/redis";
import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockAdd,
  mockGetJob,
  mockInfo,
  mockWarn,
  mockError,
  mockEnv,
  mockCount,
  initialCounts,
  mockReadSelfcheck,
  mockWriteAudit,
} = vi.hoisted(() => ({
  mockWriteAudit: vi.fn(),
  mockReadSelfcheck: vi.fn(),
  mockCount: vi.fn(),
  initialCounts: [] as unknown[][],
  mockAdd: vi.fn(),
  mockGetJob: vi.fn(),
  mockInfo: vi.fn(),
  mockWarn: vi.fn(),
  mockError: vi.fn(),
  mockEnv: {
    SUPERSET_OAUTH_CLIENT_ID: "client-id" as string | undefined,
    SUPERSET_DEPLOYMENT: "on" as "on" | "off",
    SUPERSET_SELFCHECK_TTL_MINUTES: 30,
    SUPERSET_REDIS_URL: "redis://superset-cache:6379/1" as string | undefined,
  },
}));
vi.mock("@platform/telemetry", () => ({
  Queue: class {
    add = mockAdd;
    getJob = mockGetJob;
  },
  supersetErasureTotal: {
    add: (...args: unknown[]): unknown => {
      initialCounts.push(args);
      return mockCount(...args);
    },
  },
}));
vi.mock("@platform/config", () => ({
  env: mockEnv,
  supersetErasureMode: (e: typeof mockEnv): string =>
    e.SUPERSET_DEPLOYMENT === "off"
      ? "off"
      : e.SUPERSET_OAUTH_CLIENT_ID
        ? "full"
        : "cache-only",
}));
vi.mock("@platform/logger", () => ({
  logger: { error: mockError, warn: mockWarn, info: mockInfo },
}));
vi.mock("@platform/db", () => ({
  withTenantContext: (_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({ tx: true }),
}));
vi.mock("@platform/audit", () => ({
  writeAuditEntry: mockWriteAudit,
  // Stand-in for the real uuid hash: never contains the id, and never a colon.
  auditResourceId: (id: string) =>
    `res-${[...id]
      .reverse()
      .join("")
      .replace(/[^A-Za-z0-9]/g, "_")}`,
}));
vi.mock("./redis.js", () => ({ connection: {} }));
vi.mock("@platform/redis", async () => {
  // The real resolver, so the test covers how it combines with the route's mode; only the
  // Redis read is stubbed.
  const real = await vi.importActual<typeof RedisModule>("@platform/redis");
  return {
    readSupersetSelfcheck: mockReadSelfcheck,
    resolveSupersetErasureMode: real.resolveSupersetErasureMode,
  };
});

const {
  enqueueSupersetErasure,
  eraseUserInSuperset,
  resolveSupersetErasureState,
} = await import("./superset-erasure-queue.js");

const TENANT = "bbbbbbbb-0002-4000-b000-000000000002";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetJob.mockResolvedValue(undefined);
  mockReadSelfcheck.mockResolvedValue(null);
  mockEnv.SUPERSET_OAUTH_CLIENT_ID = "client-id";
  mockEnv.SUPERSET_DEPLOYMENT = "on";
  mockEnv.SUPERSET_REDIS_URL = "redis://superset-cache:6379/1";
});

describe("enqueueSupersetErasure (#728)", () => {
  it("queues a user job under a deterministic id built from the hashed subject", async () => {
    const request = {
      kind: "user",
      tenantId: TENANT,
      subject: "393014043322875906",
    } as const;
    expect(await enqueueSupersetErasure(request)).toBe(true);
    // The same id apps/worker/src/superset-erasure.ts builds (supersetErasureJobId); the mocked
    // auditResourceId above reverses the subject.
    expect(mockAdd).toHaveBeenCalledWith("erase", request, {
      jobId: `superset-erasure-user-${TENANT}-res-${[...request.subject].reverse().join("")}`,
    });
    expect(
      (mockAdd.mock.calls[0]?.[2] as { jobId: string }).jobId,
    ).not.toContain(request.subject);
  });

  it("accepts a subject with a colon: BullMQ ids cannot contain one, so the id is built from its hash", async () => {
    await enqueueSupersetErasure({
      kind: "user",
      tenantId: TENANT,
      subject: "a:b",
    });
    const options = mockAdd.mock.calls[0]?.[2] as { jobId: string };
    expect(options.jobId).toBe(`superset-erasure-user-${TENANT}-res-b_a`);
    expect(options.jobId).not.toContain(":");
  });

  it("queues a tenant job under a deterministic id", async () => {
    await enqueueSupersetErasure({ kind: "tenant", tenantId: TENANT });
    expect(mockAdd.mock.calls[0]?.[2]).toEqual({
      jobId: `superset-erasure-tenant-${TENANT}`,
    });
  });

  it("removes a failed or completed job with the same id first, so the new request really runs", async () => {
    for (const state of ["failed", "completed"]) {
      const remove = vi.fn(async () => {});
      mockGetJob.mockResolvedValueOnce({ getState: async () => state, remove });
      mockAdd.mockClear();
      expect(
        await enqueueSupersetErasure({ kind: "tenant", tenantId: TENANT }),
      ).toBe(true);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(mockAdd).toHaveBeenCalledTimes(1);
    }
  });

  it("leaves a job that is still queued or running alone and says so", async () => {
    for (const state of ["waiting", "delayed", "active"]) {
      const remove = vi.fn(async () => {});
      mockGetJob.mockResolvedValueOnce({ getState: async () => state, remove });
      mockAdd.mockClear();
      expect(
        await enqueueSupersetErasure({ kind: "tenant", tenantId: TENANT }),
      ).toBe(true);
      expect(remove).not.toHaveBeenCalled();
      expect(mockAdd).not.toHaveBeenCalled();
    }
    expect(mockInfo).toHaveBeenCalledWith(
      expect.objectContaining({ state: "active" }),
      expect.stringContaining("already queued"),
    );
  });

  it("queues nothing with Stage 2 off, with the setting on or off", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    expect(
      await enqueueSupersetErasure({ kind: "tenant", tenantId: TENANT }),
    ).toBe(false);
    mockEnv.SUPERSET_DEPLOYMENT = "off";
    expect(
      await enqueueSupersetErasure({ kind: "tenant", tenantId: TENANT }),
    ).toBe(false);
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("queues with Stage 2 off locally only when forced (Superset reported it on, #1137)", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    const request = { kind: "tenant", tenantId: TENANT } as const;
    expect(await enqueueSupersetErasure(request)).toBe(false);
    expect(await enqueueSupersetErasure(request, { force: true })).toBe(true);
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  it("queues nothing with SUPERSET_DEPLOYMENT=off even when an OAuth client id is set, unless forced", async () => {
    mockEnv.SUPERSET_DEPLOYMENT = "off";
    const request = { kind: "tenant", tenantId: TENANT } as const;
    expect(await enqueueSupersetErasure(request)).toBe(false);
    expect(await enqueueSupersetErasure(request, { force: true })).toBe(true);
  });

  it("never throws when the queue is down, points to the runbook, and counts it for the alert", async () => {
    mockAdd.mockRejectedValueOnce(new Error("redis down"));
    expect(
      await enqueueSupersetErasure({ kind: "tenant", tenantId: TENANT }),
    ).toBe(false);
    expect(mockError).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining("runbook"),
    );
    expect(mockCount).toHaveBeenCalledWith(1, { outcome: "not_queued" });
  });

  it("starts the not-queued count at 0, so the first one still moves increase()", () => {
    expect(initialCounts).toContainEqual([0, { outcome: "not_queued" }]);
    expect(initialCounts).toContainEqual([0, { outcome: "reconciled" }]);
  });

  it("still queues when another request removed the old job a moment earlier", async () => {
    const remove = vi.fn(async () => {
      throw new Error("Missing key for job");
    });
    mockGetJob
      .mockResolvedValueOnce({ getState: async () => "failed", remove })
      .mockResolvedValueOnce(undefined);
    expect(
      await enqueueSupersetErasure({ kind: "tenant", tenantId: TENANT }),
    ).toBe(true);
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  it("reports not queued when the old failed job could not be removed and is still there", async () => {
    const stuck = {
      getState: async () => "failed",
      remove: vi.fn(async () => {
        throw new Error("redis down");
      }),
    };
    mockGetJob.mockResolvedValueOnce(stuck).mockResolvedValueOnce(stuck);
    expect(
      await enqueueSupersetErasure({ kind: "tenant", tenantId: TENANT }),
    ).toBe(false);
    expect(mockAdd).not.toHaveBeenCalled();
  });
});

describe("eraseUserInSuperset (#728): what the admin is told", () => {
  const SUBJECT = "393014043322875906";
  const run = (wasMember = true) =>
    eraseUserInSuperset({ tenantId: TENANT, subject: SUBJECT, wasMember });

  it("queues a member's erasure with Stage 2 on", async () => {
    expect(await run()).toEqual({
      status: "queued",
      switchIgnored: false,
      message: "The user's Superset data is being erased.",
    });
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  it("does not queue for a person outside this tenant, and says why", async () => {
    const outcome = await run(false);
    expect(outcome.status).toBe("not_member");
    expect(outcome.message).toMatch(/not a member of this organisation/);
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("with the deployment flag off but Superset reporting Stage 2 on, erases anyway, logs an error and says so", async () => {
    mockEnv.SUPERSET_DEPLOYMENT = "off";
    mockReadSelfcheck.mockResolvedValue(check(true));
    const outcome = await run();
    expect(outcome).toMatchObject({ status: "queued", switchIgnored: true });
    expect(outcome.message).toMatch(
      /disabled here, but it ran because Superset sign-in is on/,
    );
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockError).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining("SUPERSET_DEPLOYMENT off"),
    );
  });

  it("with SUPERSET_DEPLOYMENT=off and no report from Superset, erases nothing, says disabled and writes no audit row", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    mockEnv.SUPERSET_DEPLOYMENT = "off";
    expect(await run()).toEqual({
      status: "disabled",
      switchIgnored: false,
      message:
        "Superset data was not erased because Superset erasure is disabled.",
    });
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  const check = (stage2: boolean | null, ageMs = 1000) => ({
    checkedAt: Date.now() - ageMs,
    outcome: stage2 === null ? "unreachable" : "ok",
    stage2,
    mismatch: false,
  });

  it("with Stage 2 off confirmed by Superset and the switch on, only the cache is cleared", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    mockReadSelfcheck.mockResolvedValue(check(false));
    const outcome = await run();
    expect(outcome.status).toBe("cache_only");
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("does not claim the cache is being cleared when Superset has no cache configured", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    mockReadSelfcheck.mockResolvedValue(check(false));
    mockEnv.SUPERSET_REDIS_URL = undefined;
    const outcome = await run();
    expect(outcome.status).toBe("cache_only");
    expect(outcome.message).toContain("no cache to clear");
    expect(outcome.message).not.toContain("being cleared");
  });

  it("never says Superset holds no account when Superset's state is unconfirmed (#1137)", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    for (const none of [null, check(null), check(false, 3600_000)]) {
      mockReadSelfcheck.mockResolvedValue(none);
      const outcome = await run();
      expect(outcome.status).toBe("unverified");
      expect(outcome.message).not.toMatch(/holds no account/);
      expect(outcome.message).toMatch(/could not be confirmed/);
    }
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockCount).toHaveBeenCalledWith(1, { outcome: "unverified" });
  });

  it("writes a superset_erasure.failed audit row with status unverified for the reconciler (#1138), as the system", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    expect((await run()).status).toBe("unverified");
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit).toHaveBeenCalledWith(
      { tx: true },
      {
        tenantId: TENANT,
        actorId: "system",
        actorType: "system",
        resourceType: "user",
        resourceId: expect.stringMatching(/^res-/),
        action: "superset_erasure.failed",
        metadata: { kind: "user", status: "unverified", userId: SUBJECT },
      },
    );
  });

  it("writes no audit row for any other outcome", async () => {
    mockReadSelfcheck.mockResolvedValue(check(false));
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    expect((await run()).status).toBe("cache_only");
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = "client-id";
    expect((await run()).status).toBe("queued");
    expect((await run(false)).status).toBe("not_member");
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it("still answers unverified, and logs, when the audit row cannot be written", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    mockWriteAudit.mockRejectedValueOnce(new Error("db down"));
    expect((await run()).status).toBe("unverified");
    expect(mockError).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT }),
      expect.stringContaining("audit row for the reconciler"),
    );
  });

  it("an unreadable self-check result counts as unconfirmed", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    mockReadSelfcheck.mockResolvedValue(null);
    expect((await run()).status).toBe("unverified");
  });

  it("queues the erasure when Superset reports Stage 2 on although this service's id is unset (#1137)", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    mockReadSelfcheck.mockResolvedValue(check(true));
    const outcome = await run();
    expect(outcome.status).toBe("queued");
    expect(outcome.message).not.toMatch(/holds no account/);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockError).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining(
        "SUPERSET_DEPLOYMENT off or no SUPERSET_OAUTH_CLIENT_ID",
      ),
    );
  });

  it("the override still refuses a person outside this tenant", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    mockReadSelfcheck.mockResolvedValue(check(true));
    expect((await run(false)).status).toBe("not_member");
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("an operator's off is not overridden into unverified without a report, but Superset's Stage 2 on wins", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    mockEnv.SUPERSET_DEPLOYMENT = "off";
    expect((await run()).status).toBe("disabled");
    mockReadSelfcheck.mockResolvedValue(check(true));
    expect(await run()).toMatchObject({
      status: "queued",
      switchIgnored: true,
    });
  });

  it("does not read the self-check when this service already says Stage 2 is on", async () => {
    await run();
    expect(mockReadSelfcheck).not.toHaveBeenCalled();
  });

  it("says when the erasure could not be scheduled", async () => {
    mockAdd.mockRejectedValueOnce(new Error("redis down"));
    const outcome = await run();
    expect(outcome.status).toBe("queue_failed");
    expect(outcome.message).toMatch(/retried automatically/);
  });

  it("never puts the subject or the tenant in the message", async () => {
    for (const wasMember of [true, false]) {
      const { message } = await run(wasMember);
      expect(message).not.toContain(SUBJECT);
      expect(message).not.toContain(TENANT);
    }
  });
});

describe("resolveSupersetErasureState (#1212)", () => {
  it("returns the resolved mode with the local one it came from, without reading the self-check when local is full", async () => {
    expect(await resolveSupersetErasureState()).toEqual({
      localMode: "full",
      mode: "full",
      verified: true,
      overridden: false,
    });
    expect(mockReadSelfcheck).not.toHaveBeenCalled();
  });

  it("is unverified cache-only when this service says Stage 2 is off and Superset has not confirmed it", async () => {
    mockEnv.SUPERSET_OAUTH_CLIENT_ID = undefined;
    expect(await resolveSupersetErasureState()).toEqual({
      localMode: "cache-only",
      mode: "cache-only",
      verified: false,
      overridden: false,
    });
  });

  it("is acted on by eraseUserInSuperset without a second self-check read", async () => {
    const state = await resolveSupersetErasureState();
    mockReadSelfcheck.mockClear();
    const out = await eraseUserInSuperset({
      tenantId: TENANT,
      subject: "user-1",
      wasMember: true,
      state,
    });
    expect(out.status).toBe("queued");
    expect(mockReadSelfcheck).not.toHaveBeenCalled();
  });
});
