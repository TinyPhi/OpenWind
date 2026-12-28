/**
 * Unit tests for processSandboxResetJob (docs/specs/multi-org-sandbox.md T13). Zitadel is
 * not involved here (reset never touches org/accounts); the DB, queues, module reseeding,
 * file cleanup, and audit writes are all mocked at the service/package boundary
 * (testing-conventions.md -- never mock the database layer inside a real DB test, but this
 * is a pure unit test of the job's orchestration logic, not an isolation test).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("bullmq", () => ({
  Queue: vi.fn(),
  Worker: vi.fn().mockImplementation(function () {
    return { on: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
  }),
}));

const mockSelectLimit = vi.fn();
const mockSelect = vi.fn(() => ({
  from: () => ({ where: () => ({ limit: mockSelectLimit }) }),
}));
const mockDeleteWhere = vi.fn().mockResolvedValue(undefined);
const mockDelete = vi.fn(() => ({ where: mockDeleteWhere }));
// The sandbox's people, read from the org chart to assign reseeded records.
let orgEmployeeRows: { userId: string | null }[] = [];
// Whether the sandbox already has teams (the reset's "can this sandbox take a pack" check reads one row).
let teamRows: { id: string }[] = [];
const mockTx = {
  delete: mockDelete,
  select: () => ({
    from: (table: { table?: string }) => {
      const rows = table?.table === "teams" ? teamRows : orgEmployeeRows;
      return {
        // The org-chart read awaits the where(); the teams check adds a limit().
        where: () =>
          Object.assign(Promise.resolve(rows), {
            limit: () => Promise.resolve(rows.slice(0, 1)),
          }),
      };
    },
  }),
};
const mockWithTenantContext = vi.fn(
  (_tenantId: string, fn: (tx: unknown) => unknown) => fn(mockTx),
);
// Privileged pre-step (migration 0144): records which tables it deleted from.
const purgeDeletes: unknown[] = [];
const mockWithTenantPurgeContext = vi.fn(
  (_tenantId: string, fn: (tx: unknown) => unknown) =>
    fn({
      delete: (table: unknown) => {
        purgeDeletes.push(table);
        return { where: () => Promise.resolve(undefined) };
      },
    }),
);

const mockWithEventLogMaintenanceContext = vi.fn(
  (_tenantId: string, fn: (tx: unknown) => unknown) => fn(mockTx),
);
const mockLockRelease = vi.fn().mockResolvedValue(undefined);
const mockAcquireTenantAdvisoryLock = vi
  .fn()
  .mockResolvedValue({ acquired: true, release: mockLockRelease });
const mockRecordPlatformAdminAction = vi.fn().mockResolvedValue(undefined);

// What the lifecycle role writes to `tenants` (the recorded pack and version after a re-apply).
const lifecycleUpdates: Record<string, unknown>[] = [];
const mockWithTenantLifecycleContext = vi.fn((fn: (tx: unknown) => unknown) =>
  fn({
    update: () => ({
      set: (values: Record<string, unknown>) => {
        lifecycleUpdates.push(values);
        return { where: () => Promise.resolve(undefined) };
      },
    }),
  }),
);

vi.mock("@platform/db", () => ({
  withTenantLifecycleContext: (
    ...args: Parameters<typeof mockWithTenantLifecycleContext>
  ) => mockWithTenantLifecycleContext(...args),
  db: {
    select: (...args: unknown[]) => mockSelect(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
  withTenantContext: (...args: Parameters<typeof mockWithTenantContext>) =>
    mockWithTenantContext(...args),
  withTenantPurgeContext: (
    ...args: Parameters<typeof mockWithTenantPurgeContext>
  ) => mockWithTenantPurgeContext(...args),
  orgEmployees: { tenantId: "tenantId", userId: "userId" },
  withEventLogMaintenanceContext: (
    ...args: Parameters<typeof mockWithEventLogMaintenanceContext>
  ) => mockWithEventLogMaintenanceContext(...args),
  acquireTenantAdvisoryLock: (...args: unknown[]) =>
    mockAcquireTenantAdvisoryLock(...args),
  recordPlatformAdminAction: (...args: unknown[]) =>
    mockRecordPlatformAdminAction(...args),
  teams: { table: "teams", id: "id", tenantId: "tenantId" },
  tenants: {
    id: "id",
    isSandbox: "isSandbox",
    config: "config",
    zitadelOrgId: "zitadelOrgId",
    demoPack: "demoPack",
    demoPackVersion: "demoPackVersion",
  },
  entityInstances: { tenantId: "tenantId" },
  entityRelations: { tenantId: "tenantId" },
  workflowEvents: { tenantId: "tenantId" },
  automationExecutions: { tenantId: "tenantId" },
  outboxEvents: { tenantId: "tenantId" },
  deadLetterEvents: { tenantId: "tenantId" },
  connectorDeliveryAttempts: { tenantId: "tenantId" },
  idempotencyKeys: { tenantId: "tenantId" },
  ticketAlerts: { tenantId: "tenantId" },
  accessRequests: { tenantId: "tenantId" },
  attachments: { tenantId: "tenantId" },
  files: { tenantId: "tenantId" },
  notifications: { tenantId: "tenantId" },
  notificationRecipients: { tenantId: "tenantId" },
  savedViews: { table: "savedViews", tenantId: "tenantId" },
  labels: { tenantId: "tenantId" },
  ticketLabels: { tenantId: "tenantId" },
  entityInstanceTags: { tenantId: "tenantId" },
  scheduleExecutions: { table: "scheduleExecutions", tenantId: "tenantId" },
}));

vi.mock("drizzle-orm", () => ({
  eq: (a: unknown, b: unknown) => [a, b],
  and: (...args: unknown[]) => ["and", ...args],
  isNotNull: (a: unknown) => ["isNotNull", a],
}));

const mockWriteAuditEntry = vi.fn().mockResolvedValue(undefined);
vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => mockWriteAuditEntry(...args),
}));

const mockDeleteTenantFiles = vi.fn().mockResolvedValue(undefined);
vi.mock("@platform/files", () => ({
  deleteTenantFiles: (...args: unknown[]) => mockDeleteTenantFiles(...args),
}));

const mockSeedAllModulesData = vi.fn().mockResolvedValue(undefined);
vi.mock("./sandbox-module-data-seed.js", () => ({
  seedAllModulesData: (...args: unknown[]) => mockSeedAllModulesData(...args),
}));

vi.mock("@platform/config", () => ({ env: { DEMO_PACKS_DIR: "/packs" } }));
const mockEnsureSandboxUserRoles = vi.fn();
vi.mock("@platform/auth", () => ({
  ensureSandboxUserRoles: (...args: unknown[]) =>
    mockEnsureSandboxUserRoles(...args),
}));

// The demo-pack engine has its own tests; here it is a stand-in so these tests cover only when it is called.
const mockLoadPack = vi.fn();
const mockApplyPack = vi.fn();
const mockAssertApplicableTenant = vi.fn();
vi.mock("./demo-pack/loader.js", () => {
  class PackLoadError extends Error {
    constructor(readonly issues: { file: string; message: string }[]) {
      super("pack failed validation");
    }
  }
  return {
    PackLoadError,
    formatIssues: (issues: { file: string; message: string }[]) =>
      issues.map((i) => `${i.file}: ${i.message}`).join("\n"),
    resolvePackDir: (dir: string, id: string) => `${dir}/${id}`,
    loadPack: (...args: unknown[]) => mockLoadPack(...args),
  };
});
vi.mock("./demo-pack/apply.js", () => ({
  applyPack: (...args: unknown[]) => mockApplyPack(...args),
  assertApplicableTenant: (...args: unknown[]) =>
    mockAssertApplicableTenant(...args),
}));

const { mockLoggerError, mockLoggerWarn } = vi.hoisted(() => ({
  mockLoggerError: vi.fn(),
  mockLoggerWarn: vi.fn(),
}));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: mockLoggerWarn, error: mockLoggerError },
}));

function makeJob(tenantId: string, extraData: Record<string, unknown> = {}) {
  return {
    id: `job-${tenantId}`,
    tenantId: tenantId,
    data: { tenantId, ...extraData },
    remove: vi.fn().mockResolvedValue(undefined),
  };
}

function makeQueue(name: string, jobs: ReturnType<typeof makeJob>[] = []) {
  return {
    name,
    getJobs: vi.fn().mockResolvedValue(jobs),
  };
}

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT_ID = "22222222-2222-4222-8222-222222222222";

let automationJobs: ReturnType<typeof makeJob>[] = [];
let slaJobs: ReturnType<typeof makeJob>[] = [];
let dueDateJobs: ReturnType<typeof makeJob>[] = [];
let dueDateApproachingJobs: ReturnType<typeof makeJob>[] = [];

vi.mock("./queues.js", () => ({
  connection: {},
  get automationQueue() {
    return makeQueue("automation", automationJobs);
  },
  get slaQueue() {
    return makeQueue("sla", slaJobs);
  },
  get dueDateQueue() {
    return makeQueue("due-date", dueDateJobs);
  },
  get dueDateApproachingQueue() {
    return makeQueue("due-date-approaching", dueDateApproachingJobs);
  },
}));

const {
  processSandboxResetJob,
  RESET_TENANT_TABLES,
  startSandboxResetWorker,
  stopSandboxResetWorker,
} = await import("./sandbox-reset-worker.js");
const { Worker } = await import("bullmq");
// Read before any beforeEach clears the mock.
const consumersStartedByImport = vi.mocked(Worker).mock.calls.length;
const { PackLoadError } = await import("./demo-pack/loader.js");
const { PURGED_TENANT_TABLES } = await import("./tenant-purge.js");

beforeEach(() => {
  vi.clearAllMocks();
  automationJobs = [];
  slaJobs = [];
  dueDateJobs = [];
  dueDateApproachingJobs = [];
  purgeDeletes.length = 0;
  lifecycleUpdates.length = 0;
  teamRows = [];
  mockEnsureSandboxUserRoles.mockResolvedValue(true);
  mockAssertApplicableTenant.mockResolvedValue(undefined);
  orgEmployeeRows = [{ userId: "u-admin" }, { userId: "u-2" }];
  mockSelectLimit.mockResolvedValue([
    { isSandbox: true, config: { installed_modules: ["helpdesk", "crm"] } },
  ]);
  mockAcquireTenantAdvisoryLock.mockResolvedValue({
    acquired: true,
    release: mockLockRelease,
  });
});

describe("processSandboxResetJob with a demo pack (ADR-022 Amendment 1, #1261)", () => {
  const PACK = {
    manifest: {
      id: "own-config-pack",
      version: 4,
      title: "Own config",
      requiresModules: [] as string[],
    },
  };
  const APPLIED = {
    entities: 40,
    personas: [
      { userId: "u-boss", role: "admin", email: "boss@x.test" },
      { userId: "u-sup", role: "agent", email: "sup@x.test" },
      { userId: "u-res", role: "user", email: "res@x.test" },
    ],
  };
  const row = (extra: Record<string, unknown> = {}) => [
    {
      isSandbox: true,
      config: {},
      zitadelOrgId: "org-1",
      demoPack: "own-config-pack",
      ...extra,
    },
  ];
  const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
    fn.mock.invocationCallOrder[0] as number;

  beforeEach(() => {
    mockSelectLimit.mockResolvedValue(row());
    mockLoadPack.mockResolvedValue(PACK);
    mockApplyPack.mockResolvedValue(APPLIED);
  });

  it("re-applies the recorded pack after the wipe and the reseed, and records its version", async () => {
    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));

    expect(mockLoadPack).toHaveBeenCalledWith("/packs/own-config-pack");
    expect(mockApplyPack).toHaveBeenCalledWith(PACK, { tenantId: TENANT_ID });
    expect(order(mockSeedAllModulesData)).toBeLessThan(order(mockApplyPack));
    expect(order(mockDelete)).toBeLessThan(order(mockApplyPack));
    expect(lifecycleUpdates).toEqual([
      { demoPack: "own-config-pack", demoPackVersion: "4" },
    ]);
  });

  it("gives the agent and admin personas their role again, and not plain users", async () => {
    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));

    expect(mockEnsureSandboxUserRoles).toHaveBeenCalledTimes(2);
    expect(mockEnsureSandboxUserRoles).toHaveBeenCalledWith("u-boss", "org-1", [
      "admin",
    ]);
    expect(mockEnsureSandboxUserRoles).toHaveBeenCalledWith("u-sup", "org-1", [
      "agent",
    ]);
  });

  it("names the pack and its version on the completed audit entry", async () => {
    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "sandbox.reset_completed",
        metadata: expect.objectContaining({
          pack: "own-config-pack",
          packVersion: "4",
        }),
      }),
    );
  });

  it("refuses, before wiping anything, to switch a sandbox that has a pack to a different one", async () => {
    // Found on the real stack: a reset keeps the first pack's teams, so the second pack's apply is refused after the
    // wipe, leaving the sandbox empty. It must fail while the data is still there.
    await expect(
      processSandboxResetJob(
        makeJob(TENANT_ID, { requestedBy: "a-1", pack: "other-pack" }),
      ),
    ).rejects.toThrow("SANDBOX_RESET_PACK_SWITCH_UNSUPPORTED");

    expect(mockLoadPack).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    // The state is read under the lock (review of #1384, S2), and a refusal releases it.
    expect(mockAcquireTenantAdvisoryLock).toHaveBeenCalledTimes(1);
    expect(mockLockRelease).toHaveBeenCalledTimes(1);
    expect(lifecycleUpdates).toEqual([]);
  });

  it("accepts a pack that is the recorded one, and re-applies it", async () => {
    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "a-1", pack: "own-config-pack" }),
    );

    expect(mockApplyPack).toHaveBeenCalledTimes(1);
  });

  it("adds a pack to a sandbox that has none and has no teams, and records it", async () => {
    mockSelectLimit.mockResolvedValue(row({ demoPack: null }));
    teamRows = [];
    mockLoadPack.mockResolvedValue({
      manifest: { ...PACK.manifest, id: "other-pack", version: 1 },
    });

    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "a-1", pack: "other-pack" }),
    );

    expect(mockLoadPack).toHaveBeenCalledWith("/packs/other-pack");
    // The id first, with no version, then the version once everything succeeded (review of #1384, G1).
    expect(lifecycleUpdates).toEqual([
      { demoPack: "other-pack", demoPackVersion: null },
      { demoPack: "other-pack", demoPackVersion: "1" },
    ]);
  });

  it("refuses, before wiping, to add a pack to a sandbox that already has teams but no recorded pack", async () => {
    mockSelectLimit.mockResolvedValue(row({ demoPack: null }));
    teamRows = [{ id: "team-1" }];

    await expect(
      processSandboxResetJob(
        makeJob(TENANT_ID, { requestedBy: "a-1", pack: "other-pack" }),
      ),
    ).rejects.toThrow("SANDBOX_RESET_PACK_SANDBOX_NOT_EMPTY");

    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockApplyPack).not.toHaveBeenCalled();
  });

  it("resets exactly as before when the sandbox has no pack and none is asked for", async () => {
    mockSelectLimit.mockResolvedValue(
      row({ demoPack: null, config: { installed_modules: ["helpdesk"] } }),
    );

    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));

    expect(mockLoadPack).not.toHaveBeenCalled();
    expect(mockApplyPack).not.toHaveBeenCalled();
    expect(lifecycleUpdates).toEqual([]);
    expect(mockSeedAllModulesData).toHaveBeenCalledWith(
      TENANT_ID,
      ["helpdesk"],
      expect.anything(),
    );
  });

  it("with a pack of null, forgets a recorded pack that is no longer installed and resets without it", async () => {
    // The recorded pack is gone from this host: loading it would fail, so it must not even be tried.
    mockLoadPack.mockRejectedValue(
      new PackLoadError([{ file: "/packs/own-config-pack", message: "gone" }]),
    );

    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "a-1", pack: null }),
    );

    expect(mockLoadPack).not.toHaveBeenCalled();
    expect(mockApplyPack).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalled();
    expect(lifecycleUpdates).toEqual([
      { demoPack: null, demoPackVersion: null },
    ]);
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "sandbox.reset_completed",
        metadata: expect.objectContaining({ packCleared: "own-config-pack" }),
      }),
    );
  });

  it("with a pack of null on a sandbox that has none, changes nothing on the tenant", async () => {
    mockSelectLimit.mockResolvedValue(row({ demoPack: null }));

    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "a-1", pack: null }),
    );

    expect(lifecycleUpdates).toEqual([]);
    expect(mockLoadPack).not.toHaveBeenCalled();
  });

  it("never shows an absolute path when the pack folder is missing", async () => {
    mockLoadPack.mockRejectedValue(
      new PackLoadError([
        {
          file: "/app/demo-packs/own-config-pack",
          message: "pack directory does not exist",
        },
      ]),
    );

    const failure = processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "a-1" }),
    );

    await expect(failure).rejects.toThrow(
      "SANDBOX_RESET_PACK_INVALID: own-config-pack: pack directory does not exist",
    );
    await expect(failure).rejects.not.toThrow("/app");
  });

  it("does not re-apply when the demo-pack command asks for a wipe only (it applies the pack itself)", async () => {
    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "demo-pack-cli", skipPack: true }),
    );

    expect(mockLoadPack).not.toHaveBeenCalled();
    expect(mockApplyPack).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalled();
  });

  it("fails before wiping anything when the pack does not validate, so the data is still there", async () => {
    mockLoadPack.mockRejectedValue(
      new PackLoadError([{ file: "pack.json", message: "bad persona role" }]),
    );

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" })),
    ).rejects.toThrow(
      "SANDBOX_RESET_PACK_INVALID: pack.json: bad persona role",
    );

    expect(mockDelete).not.toHaveBeenCalled();
    expect(purgeDeletes).toEqual([]);
    expect(mockLockRelease).toHaveBeenCalledTimes(1);
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "sandbox.reset_failed",
        metadata: expect.objectContaining({
          error: expect.stringContaining("SANDBOX_RESET_PACK_INVALID"),
        }),
      }),
    );
  });

  it("refuses, before wiping, a pack that brings its own configuration onto a sandbox that has the standard modules", async () => {
    mockSelectLimit.mockResolvedValue(
      row({ config: { installed_modules: ["helpdesk", "crm"] } }),
    );

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" })),
    ).rejects.toThrow("SANDBOX_RESET_PACK_MODULES_CONFLICT");

    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockApplyPack).not.toHaveBeenCalled();
  });

  it("re-applies such a pack when the module list holds only entries that are not slugs (#1547)", async () => {
    mockSelectLimit.mockResolvedValue(
      row({ config: { installed_modules: [5, null, "", ["crm"]] } }),
    );

    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));

    expect(mockApplyPack).toHaveBeenCalled();
  });

  it("fails the reset, with the reason audited and the recorded pack unchanged, when the apply fails", async () => {
    mockApplyPack.mockRejectedValue(new Error("pack apply failed: no state"));

    const failure = processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "a-1" }),
    );
    await expect(failure).rejects.toThrow(
      'SANDBOX_RESET_PACK_APPLY_FAILED: "own-config-pack" did not apply',
    );
    // The engine's own text goes to the worker log, not into the error the platform admin can see.
    await expect(failure).rejects.not.toThrow("no state");

    expect(lifecycleUpdates).toEqual([]);
    expect(mockLockRelease).toHaveBeenCalled();
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_failed" }),
    );
  });

  it("fails the reset when a persona cannot be given its role", async () => {
    mockEnsureSandboxUserRoles.mockResolvedValue(false);

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" })),
    ).rejects.toThrow("SANDBOX_RESET_PACK_ROLE_GRANT_FAILED: 2 of the pack's");

    expect(lifecycleUpdates).toEqual([]);
  });

  // Review of #1384, G1: a first pack whose apply fails part-way left its teams behind and no recorded pack, so the
  // next reset was refused as "sandbox not empty" and the sandbox could only be deleted.
  it("keeps a first pack recorded when its apply fails, so the next reset retries instead of being refused", async () => {
    mockSelectLimit.mockResolvedValue(row({ demoPack: null }));
    teamRows = [];
    mockLoadPack.mockResolvedValue({
      manifest: { ...PACK.manifest, id: "other-pack", version: 1 },
    });
    mockApplyPack.mockRejectedValueOnce(new Error("database detail"));

    await expect(
      processSandboxResetJob(
        makeJob(TENANT_ID, { requestedBy: "a-1", pack: "other-pack" }),
      ),
    ).rejects.toThrow("SANDBOX_RESET_PACK_APPLY_FAILED");
    // The id is recorded and the version is not: nothing claims the pack was fully applied.
    expect(lifecycleUpdates).toEqual([
      { demoPack: "other-pack", demoPackVersion: null },
    ]);

    // The pack's teams now exist and its id is recorded: the same reset, run again, is accepted and completes.
    lifecycleUpdates.splice(0);
    mockSelectLimit.mockResolvedValue(row({ demoPack: "other-pack" }));
    teamRows = [{ id: "team-1" }];
    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));
    expect(lifecycleUpdates).toEqual([
      { demoPack: "other-pack", demoPackVersion: "1" },
    ]);
  });

  it("does not write the pack id a second time when it is already the recorded one", async () => {
    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));

    expect(lifecycleUpdates).toEqual([
      { demoPack: "own-config-pack", demoPackVersion: "4" },
    ]);
  });

  // Review of #1384, S3.
  it("deletes the tenant's stored files before the pack is applied", async () => {
    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));

    expect(mockDeleteTenantFiles).toHaveBeenCalledWith(TENANT_ID);
    expect(order(mockDeleteTenantFiles)).toBeLessThan(order(mockApplyPack));
  });

  // Review of #1384, S2.
  it("reads the sandbox's recorded pack under the lifecycle lock, not before it", async () => {
    // Between the first read and the lock another reset forgot the pack: this reset must act on that, not on the
    // state it saw first.
    mockSelectLimit
      .mockResolvedValueOnce(row({ demoPack: "own-config-pack" }))
      .mockResolvedValueOnce(row({ demoPack: null, config: {} }));

    await processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "a-1" }));

    expect(mockSelectLimit.mock.invocationCallOrder[1] ?? 0).toBeGreaterThan(
      order(mockAcquireTenantAdvisoryLock),
    );
    expect(mockLoadPack).not.toHaveBeenCalled();
    expect(mockApplyPack).not.toHaveBeenCalled();
  });
});

describe("processSandboxResetJob", () => {
  it("wipes business data, reseeds installed modules, and writes a completed audit entry", async () => {
    const job = makeJob(TENANT_ID, { requestedBy: "admin-1" });

    await processSandboxResetJob(job);

    expect(mockWithTenantContext).toHaveBeenCalledWith(
      TENANT_ID,
      expect.any(Function),
    );
    expect(mockDelete).toHaveBeenCalled();
    expect(mockWithEventLogMaintenanceContext).toHaveBeenCalledWith(
      TENANT_ID,
      expect.any(Function),
    );
    expect(mockSeedAllModulesData).toHaveBeenCalledWith(
      TENANT_ID,
      ["helpdesk", "crm"],
      ["u-admin", "u-2"],
    );
    expect(mockDeleteTenantFiles).toHaveBeenCalledWith(TENANT_ID);
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: TENANT_ID,
        action: "sandbox.reset_completed",
        actorId: "admin-1",
      }),
    );
    expect(mockRecordPlatformAdminAction).toHaveBeenCalledWith({
      actorSub: "admin-1",
      action: "sandbox.reset",
      targetTenantId: TENANT_ID,
    });
  });

  it("does not write a platform-admin audit record when the reset fails", async () => {
    mockWithTenantContext.mockRejectedValueOnce(new Error("db down"));

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).rejects.toThrow("db down");

    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();
  });

  it("cancels only this tenant's queued jobs, across all four queues, and leaves other tenants' jobs alone", async () => {
    const ownJob1 = makeJob(TENANT_ID);
    const ownJob2 = makeJob(TENANT_ID);
    const otherJob = makeJob(OTHER_TENANT_ID);
    automationJobs = [ownJob1, otherJob];
    slaJobs = [ownJob2];
    dueDateJobs = [otherJob];
    dueDateApproachingJobs = [];

    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "admin-1" }),
    );

    expect(ownJob1.remove).toHaveBeenCalled();
    expect(ownJob2.remove).toHaveBeenCalled();
    expect(otherJob.remove).not.toHaveBeenCalled();
  });

  it("continues past a job that fails to be removed, cancelling the rest", async () => {
    const failingJob = makeJob(TENANT_ID);
    failingJob.remove.mockRejectedValueOnce(new Error("redis blip"));
    const okJob = makeJob(TENANT_ID);
    automationJobs = [failingJob, okJob];

    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "admin-1" }),
    );

    expect(failingJob.remove).toHaveBeenCalled();
    expect(okJob.remove).toHaveBeenCalled();
    expect(mockLoggerError).toHaveBeenCalled();
    // The job still completes successfully despite one cancellation failure.
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_completed" }),
    );
  });

  it("falls back to an empty module list when tenants.config has no installed_modules", async () => {
    mockSelectLimit.mockResolvedValue([{ isSandbox: true, config: {} }]);

    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "admin-1" }),
    );

    expect(mockSeedAllModulesData).toHaveBeenCalledWith(
      TENANT_ID,
      [],
      ["u-admin", "u-2"],
    );
  });

  it("reseeds only the module slugs in installed_modules (#1547)", async () => {
    mockSelectLimit.mockResolvedValue([
      { isSandbox: true, config: { installed_modules: [5, "crm", null, ""] } },
    ]);

    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "admin-1" }),
    );

    expect(mockSeedAllModulesData).toHaveBeenCalledWith(
      TENANT_ID,
      ["crm"],
      ["u-admin", "u-2"],
    );
  });

  it("deletes schedule_executions and saved_views through the purge role, never plain db", async () => {
    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "admin-1" }),
    );

    expect(mockWithTenantPurgeContext).toHaveBeenCalledWith(
      TENANT_ID,
      expect.any(Function),
    );
    expect(purgeDeletes).toEqual([
      expect.objectContaining({ table: "scheduleExecutions" }),
      expect.objectContaining({ table: "savedViews" }),
    ]);
    // Plain db is only ever read here (the tenant row), never written.
    expect(mockDelete).not.toHaveBeenCalledWith(
      expect.objectContaining({ table: "scheduleExecutions" }),
    );
  });

  it("reseeds unassigned when the sandbox has no people with a user id", async () => {
    orgEmployeeRows = [];

    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "admin-1" }),
    );

    expect(mockSeedAllModulesData).toHaveBeenCalledWith(
      TENANT_ID,
      ["helpdesk", "crm"],
      [],
    );
  });

  it("throws and writes a failed audit entry when the tenant row is not found", async () => {
    mockSelectLimit.mockResolvedValue([]);

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).rejects.toThrow("SANDBOX_RESET_TENANT_NOT_FOUND");

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_failed" }),
    );
    expect(mockSeedAllModulesData).not.toHaveBeenCalled();
  });

  it("throws and writes a failed audit entry when the tenant is not a sandbox", async () => {
    mockSelectLimit.mockResolvedValue([{ isSandbox: false, config: {} }]);

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).rejects.toThrow("SANDBOX_RESET_NOT_A_SANDBOX");

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_failed" }),
    );
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("writes a failed audit entry and rethrows when the wipe transaction itself fails", async () => {
    mockWithTenantContext.mockRejectedValueOnce(new Error("db down"));

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).rejects.toThrow("db down");

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "sandbox.reset_failed",
        metadata: expect.objectContaining({ error: "db down" }),
      }),
    );
    expect(mockSeedAllModulesData).not.toHaveBeenCalled();
  });

  it("throws and writes a failed audit entry when the sandbox-lifecycle lock is already held (review finding, PR #832)", async () => {
    mockAcquireTenantAdvisoryLock.mockResolvedValue({
      acquired: false,
      release: vi.fn(),
    });

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).rejects.toThrow("SANDBOX_RESET_LOCK_NOT_ACQUIRED");

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_failed" }),
    );
    // Nothing wiped: the only tenant-context call is the failure audit write itself.
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockWithTenantContext).toHaveBeenCalledTimes(1);
  });

  it("acquires the sandbox-lifecycle lock before wiping and releases it after a successful reset", async () => {
    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "admin-1" }),
    );

    expect(mockAcquireTenantAdvisoryLock).toHaveBeenCalledWith(
      TENANT_ID,
      "sandbox-lifecycle",
    );
    expect(mockLockRelease).toHaveBeenCalled();
  });

  it("still releases the lock when the wipe fails partway through", async () => {
    mockWithTenantContext.mockRejectedValueOnce(new Error("db down"));

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).rejects.toThrow("db down");

    expect(mockLockRelease).toHaveBeenCalled();
  });

  it("RESET_TENANT_TABLES is a strict subset of PURGED_TENANT_TABLES (review finding, PR #832)", () => {
    for (const table of RESET_TENANT_TABLES) {
      expect(PURGED_TENANT_TABLES).toContain(table);
    }
  });

  it("never resets the tenants row, so a sandbox keeps its name and logo (R12)", () => {
    expect(RESET_TENANT_TABLES).not.toContain("tenants");
  });

  it("completes the reset when the platform-admin audit record fails (PR #859 review [C])", async () => {
    mockRecordPlatformAdminAction.mockRejectedValueOnce(new Error("db down"));

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalled();
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_completed" }),
    );
    expect(mockWriteAuditEntry).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_failed" }),
    );
  });

  it("completes the reset and logs error when deleteTenantFiles fails (T13 gap, #836)", async () => {
    mockDeleteTenantFiles.mockRejectedValueOnce(new Error("s3 down"));

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_ID }),
      "sandbox reset: file deletion failed (best-effort, continuing)",
    );
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_completed" }),
    );
    expect(mockWriteAuditEntry).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.reset_failed" }),
    );
  });

  // admin_audit_log is RLS-protected and the worker connects as app_user: an audit write on
  // the plain connection is rejected every time, so it must go through withTenantContext.
  it("writes the completed audit entry inside the tenant context", async () => {
    await processSandboxResetJob(
      makeJob(TENANT_ID, { requestedBy: "admin-1" }),
    );

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      mockTx,
      expect.objectContaining({
        tenantId: TENANT_ID,
        action: "sandbox.reset_completed",
      }),
    );
  });

  it("writes the failed audit entry inside the tenant context", async () => {
    mockWithTenantContext.mockRejectedValueOnce(new Error("db down"));

    await expect(
      processSandboxResetJob(makeJob(TENANT_ID, { requestedBy: "admin-1" })),
    ).rejects.toThrow("db down");

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      mockTx,
      expect.objectContaining({ action: "sandbox.reset_failed" }),
    );
    expect(mockWithTenantContext).toHaveBeenLastCalledWith(
      TENANT_ID,
      expect.any(Function),
    );
  });
});

describe("the reset queue consumer", () => {
  it("is not started by importing the module", () => {
    expect(consumersStartedByImport).toBe(0);
  });

  it("is started once, by the explicit call", async () => {
    startSandboxResetWorker();
    startSandboxResetWorker();
    expect(Worker).toHaveBeenCalledOnce();
    expect(vi.mocked(Worker).mock.calls[0]?.[0]).toBe("sandbox-reset");
    await stopSandboxResetWorker();
  });
});
