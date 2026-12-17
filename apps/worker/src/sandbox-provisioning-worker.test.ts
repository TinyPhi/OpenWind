/**
 * sandbox-provisioning-worker.test.ts
 *
 * Unit tests for processSandboxProvisioningJob (docs/specs/multi-org-sandbox.md T7).
 * Zitadel calls, the DB, org-directory sync, and audit writes are all mocked at the
 * service/package boundary (testing-conventions.md -- never mock the database layer
 * itself inside a real DB test, but this is a pure unit test of the job's orchestration
 * logic, not an isolation test against a real Postgres instance).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("bullmq", () => ({
  Queue: vi.fn(),
  Worker: vi.fn().mockImplementation(function () {
    return { on: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };
  }),
}));

const mockReturning = vi.fn();
const mockValues = vi.fn(() => ({ returning: mockReturning }));
const mockInsert = vi.fn(() => ({ values: mockValues }));
const mockWhere = vi.fn().mockResolvedValue(undefined);
const mockSet = vi.fn(() => ({ where: mockWhere }));
const mockUpdate = vi.fn(() => ({ set: mockSet }));
const mockDeleteWhere = vi.fn().mockResolvedValue(undefined);
const mockDelete = vi.fn(() => ({ where: mockDeleteWhere }));
// tenants writes must run inside tenant_lifecycle_role (app_user can't, #405/#408). The
// lifecycle tx reuses the builder spies so existing assertions hold; plain `db` no longer
// has them, so a tenants write on the plain connection throws here.
// What the rollback's hand-off to the purge writes to `tenants`, and what that guarded update reports matching.
const handOffSets: Record<string, unknown>[] = [];
let handOffMatches: { id: string }[] = [{ id: "t" }];
const mockWithTenantLifecycleContext = vi.fn((fn: (tx: unknown) => unknown) =>
  fn({
    insert: (...args: unknown[]) => mockInsert(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        handOffSets.push(values);
        return { where: () => ({ returning: () => handOffMatches }) };
      },
    }),
  }),
);
const mockRecordPlatformAdminAction = vi.fn().mockResolvedValue(undefined);
// Stands in for the transaction withTenantContext opens, so tests can tell an audit write
// made inside the tenant context from one made on the plain connection.
// tenant_users rows written inside the tenant context (seeded accounts registered as members).
const tenantUserInserts: unknown[] = [];
const mockTenantTx = {
  tenantTx: true,
  insert: () => ({
    values: (rows: unknown) => {
      tenantUserInserts.push(rows);
      return { onConflictDoNothing: () => Promise.resolve(undefined) };
    },
  }),
};
const mockWithTenantContext = vi.fn(
  (_tenantId: string, fn: (tx: unknown) => unknown) => fn(mockTenantTx),
);
vi.mock("@platform/db", () => ({
  db: {
    update: (...args: unknown[]) => mockUpdate(...args),
  },
  withTenantLifecycleContext: (fn: (tx: unknown) => unknown) =>
    mockWithTenantLifecycleContext(fn),
  withTenantContext: (...args: Parameters<typeof mockWithTenantContext>) =>
    mockWithTenantContext(...args),
  tenants: {},
  tenantUsers: {},
  sandboxProvisioningJobs: {},
  recordPlatformAdminAction: (...args: unknown[]) =>
    mockRecordPlatformAdminAction(...args),
}));

const mockWriteAuditEntry = vi.fn().mockResolvedValue(undefined);
vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => mockWriteAuditEntry(...args),
}));

const mockCreateOrg = vi.fn();
const mockDeleteOrg = vi.fn().mockResolvedValue(true);
const mockCreateHumanUser = vi.fn();
const mockGrantProjectToOrg = vi.fn();
const mockAuthorizeUser = vi.fn();
const mockSetUserOrgMetadata = vi.fn();
const mockGenerateSandboxOrgTemplate = vi.fn();
const mockStoreSandboxHandoverCredentials = vi
  .fn()
  .mockResolvedValue(undefined);
const mockEnsureSandboxUserRoles = vi.fn();
const mockInvalidateTenantStatusCache = vi.fn();
vi.mock("@platform/auth", () => ({
  ensureSandboxUserRoles: (...args: unknown[]) =>
    mockEnsureSandboxUserRoles(...args),
  invalidateTenantStatusCache: (...args: unknown[]) =>
    mockInvalidateTenantStatusCache(...args),
  createOrg: (...args: unknown[]) => mockCreateOrg(...args),
  deleteOrg: (...args: unknown[]) => mockDeleteOrg(...args),
  createHumanUser: (...args: unknown[]) => mockCreateHumanUser(...args),
  grantProjectToOrg: (...args: unknown[]) => mockGrantProjectToOrg(...args),
  authorizeUser: (...args: unknown[]) => mockAuthorizeUser(...args),
  setUserOrgMetadata: (...args: unknown[]) => mockSetUserOrgMetadata(...args),
  generateSandboxOrgTemplate: () => mockGenerateSandboxOrgTemplate(),
  nextEmailCandidate: (
    template: { emailLocalPart: string },
    domain: string,
    attempt: number,
  ) =>
    attempt === 0
      ? `${template.emailLocalPart}@${domain}`
      : `${template.emailLocalPart}${attempt}@${domain}`,
  storeSandboxHandoverCredentials: (...args: unknown[]) =>
    mockStoreSandboxHandoverCredentials(...args),
}));

const mockRunOrgDirectorySync = vi.fn();
vi.mock("@platform/org-directory", () => ({
  runOrgDirectorySync: (...args: unknown[]) => mockRunOrgDirectorySync(...args),
  ZitadelOrgSourceImporter: vi.fn(),
}));

const { mockLoggerWarn } = vi.hoisted(() => ({ mockLoggerWarn: vi.fn() }));
vi.mock("@platform/logger", () => ({
  logger: { info: vi.fn(), warn: mockLoggerWarn, error: vi.fn() },
}));

vi.mock("@platform/config", () => ({
  env: { ZITADEL_ISSUER: "http://localhost:8080", DEMO_PACKS_DIR: "/packs" },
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

const mockPurgeAdd = vi.fn();
vi.mock("./queues.js", () => ({
  connection: {},
  tenantPurgeQueue: { add: (...args: unknown[]) => mockPurgeAdd(...args) },
}));

const mockInstallCoreModulesForSandbox = vi
  .fn()
  .mockResolvedValue({ succeeded: [], failed: [] });
vi.mock("./sandbox-module-install.js", () => ({
  installCoreModulesForSandbox: (...args: unknown[]) =>
    mockInstallCoreModulesForSandbox(...args),
}));

const mockSeedAllModulesData = vi.fn().mockResolvedValue(undefined);
vi.mock("./sandbox-module-data-seed.js", () => ({
  seedAllModulesData: (...args: unknown[]) => mockSeedAllModulesData(...args),
}));

const { processSandboxProvisioningJob } =
  await import("./sandbox-provisioning-worker.js");
const { PackLoadError } = await import("./demo-pack/loader.js");

function makeTemplate(memberCount: number) {
  return {
    admin: {
      givenName: "Olivia",
      familyName: "Smith",
      emailLocalPart: "olivia.smith",
      role: "admin" as const,
      department: "engineering",
      title: "Engineering Manager",
      reportsTo: null,
    },
    members: Array.from({ length: memberCount }, (_, i) => ({
      givenName: `Member${i}`,
      familyName: "Doe",
      emailLocalPart: `member${i}.doe`,
      role: "member" as const,
      department: "engineering",
      title: "Software Engineer",
      reportsTo: 0 as number | null,
    })),
  };
}

beforeEach(() => {
  tenantUserInserts.length = 0;
  vi.clearAllMocks();
  mockReturning.mockResolvedValue([{ id: "tenant-1" }]);
  mockWhere.mockResolvedValue(undefined);
  mockDeleteWhere.mockResolvedValue(undefined);
  mockCreateOrg.mockResolvedValue({ ok: true, orgId: "org-1" });
  mockDeleteOrg.mockResolvedValue(true);
  mockGrantProjectToOrg.mockResolvedValue(true);
  mockAuthorizeUser.mockResolvedValue(true);
  mockSetUserOrgMetadata.mockResolvedValue(true);
  mockInstallCoreModulesForSandbox.mockResolvedValue({
    succeeded: [
      "helpdesk",
      "crm",
      "hrms",
      "reimbursements",
      "projects",
      "invoicing",
      "procurement",
    ],
    failed: [],
  });
  mockSeedAllModulesData.mockResolvedValue(undefined);
  mockEnsureSandboxUserRoles.mockResolvedValue(true);
  mockAssertApplicableTenant.mockResolvedValue(undefined);
  handOffSets.length = 0;
  handOffMatches = [{ id: "t" }];
  mockPurgeAdd.mockResolvedValue(undefined);
  mockRunOrgDirectorySync.mockResolvedValue({
    status: "ok",
    syncedAt: new Date(),
    employeeCount: 1,
    cyclesBroken: 0,
    reparented: 0,
  });
});

// The last job-status write -- skips the rollback's result_tenant_id clear, which has no status.
function lastProgressUpdate(): Record<string, unknown> {
  const call = mockSet.mock.calls.findLast(
    ([patch]) => "status" in (patch as Record<string, unknown>),
  );
  if (!call) throw new Error("no job status update was written");
  return call[0] as Record<string, unknown>;
}

describe("processSandboxProvisioningJob", () => {
  it("writes department, title and manager metadata so the org chart has levels", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
    let n = 0;
    mockCreateHumanUser.mockImplementation(() =>
      Promise.resolve({ ok: true, userId: `user-${n++}` }),
    );

    await processSandboxProvisioningJob({
      id: "job-1",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(mockSetUserOrgMetadata.mock.calls).toEqual([
      [
        "user-0",
        {
          managerId: null,
          department: "engineering",
          title: "Engineering Manager",
        },
      ],
      [
        "user-1",
        {
          managerId: "user-0",
          department: "engineering",
          title: "Software Engineer",
        },
      ],
      [
        "user-2",
        {
          managerId: "user-0",
          department: "engineering",
          title: "Software Engineer",
        },
      ],
    ]);
  });

  it("creates the org, the tenant row, every seeded account, and runs the directory sync", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
    mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });

    const result = await processSandboxProvisioningJob({
      id: "job-1",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(mockCreateOrg).toHaveBeenCalledWith("Acme Sandbox");
    expect(mockInsert).toHaveBeenCalled();
    expect(mockCreateHumanUser).toHaveBeenCalledTimes(3); // 1 admin + 2 members
    expect(result.zitadelOrgId).toBe("org-1");
    expect(result.seededAccountCount).toBe(3);
    expect(result.failedAccountCount).toBe(0);
    expect(typeof result.tenantId).toBe("string");
    expect(result.tenantId.length).toBeGreaterThan(0);
    expect(mockRunOrgDirectorySync).toHaveBeenCalledWith(
      result.tenantId,
      expect.anything(),
      "admin-1",
    );
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: result.tenantId,
        action: "sandbox.provisioning_completed",
        actorId: "admin-1",
      }),
    );
    expect(mockRecordPlatformAdminAction).toHaveBeenCalledWith({
      actorSub: "admin-1",
      action: "sandbox.created",
      targetTenantId: result.tenantId,
    });

    // T8: the final progress row is just a bare "done" status -- no credentials (security
    // review: those live in Redis, not this table, see storeSandboxHandoverCredentials).
    const finalUpdate = lastProgressUpdate();
    expect(finalUpdate.status).toBe("completed");
    expect(finalUpdate.completedSteps).toBe(2 + 5); // makeTemplate(2) -> totalSteps = members.length + 5
    expect(finalUpdate).not.toHaveProperty("defaultPassword");
    expect(JSON.stringify(finalUpdate)).not.toContain("Ow-");
    expect(finalUpdate).not.toHaveProperty("seededAccounts");
    expect(mockUpdate).toHaveBeenCalledWith(expect.anything());

    // Review finding (PR #804): no password may be part of the job's return value --
    // BullMQ's removeOnComplete would otherwise persist it in Redis for 1h.
    // storeSandboxHandoverCredentials (T21, below) is the one and only place they go.
    expect(result).not.toHaveProperty("defaultPassword");
    expect(JSON.stringify(result)).not.toContain("Ow-");

    // T21: the handover artifact goes to Redis (7-day TTL) instead.
    expect(mockStoreSandboxHandoverCredentials).toHaveBeenCalledWith(
      result.tenantId,
      {
        seededAccounts: expect.arrayContaining([
          expect.objectContaining({
            role: "admin",
            username: expect.any(String),
            password: expect.stringMatching(/^Ow-.+-9!$/),
          }),
          expect.objectContaining({
            role: "user",
            username: expect.any(String),
            password: expect.stringMatching(/^Ow-.+-9!$/),
          }),
        ]),
      },
    );

    // Review finding (PR #805): zitadelOrgId was never written to the row -- always NULL.
    expect(finalUpdate.zitadelOrgId).toBe("org-1");

    // T9/T10: core modules are installed, then data is seeded only for the modules
    // that installed successfully.
    // The sandbox's admin owns the seeded workflows (docs/specs/mandatory-ticket-fields.md R7).
    expect(mockInstallCoreModulesForSandbox).toHaveBeenCalledWith(
      result.tenantId,
      "user-x",
    );
    // Records are assigned across the seeded accounts: the admin plus both members.
    expect(mockSeedAllModulesData).toHaveBeenCalledWith(
      result.tenantId,
      [
        "helpdesk",
        "crm",
        "hrms",
        "reimbursements",
        "projects",
        "invoicing",
        "procurement",
      ],
      ["user-x", "user-x", "user-x"],
    );
  });

  describe("demo pack (ADR-022 Amendment 1, #1261)", () => {
    const PACK = {
      manifest: {
        id: "own-config-pack",
        version: 3,
        title: "Own config",
        requiresModules: [] as string[],
      },
    };
    const APPLIED = {
      entities: 12,
      personas: [
        { userId: "u-boss", role: "admin", email: "boss@x.test" },
        { userId: "u-sup", role: "agent", email: "sup@x.test" },
        { userId: "u-res", role: "user", email: "res@x.test" },
      ],
    };

    // null, not undefined, means "no pack": an undefined argument would take the default.
    const run = (pack: string | null = "own-config-pack") => {
      mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
      mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });
      mockLoadPack.mockResolvedValue(PACK);
      mockApplyPack.mockResolvedValue(APPLIED);
      return processSandboxProvisioningJob({
        id: "job-1",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          installCoreModules: false,
          requestedBy: "admin-1",
          ...(pack === null ? {} : { pack }),
        },
      });
    };
    const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
      fn.mock.invocationCallOrder[0] as number;

    it("loads and validates the pack before any organisation exists, so a bad pack leaves nothing behind", async () => {
      await run();

      expect(mockLoadPack).toHaveBeenCalledWith("/packs/own-config-pack");
      expect(order(mockLoadPack)).toBeLessThan(order(mockCreateOrg));
    });

    it("records the pack and its version on the new tenant row", async () => {
      await run();

      expect(mockValues).toHaveBeenCalledWith(
        expect.objectContaining({
          demoPack: "own-config-pack",
          demoPackVersion: "3",
        }),
      );
    });

    it("applies the pack after every account exists and before the directory sync, as the tenant", async () => {
      const result = await run();

      expect(mockAssertApplicableTenant).toHaveBeenCalledWith(
        result.tenantId,
        [],
      );
      expect(mockApplyPack).toHaveBeenCalledWith(PACK, {
        tenantId: result.tenantId,
      });
      const lastAccount =
        mockCreateHumanUser.mock.invocationCallOrder.at(-1) ?? 0;
      expect(order(mockApplyPack)).toBeGreaterThan(lastAccount);
      expect(order(mockApplyPack)).toBeLessThan(order(mockRunOrgDirectorySync));
    });

    it("gives the admin and agent personas their role in the organisation and leaves plain users alone", async () => {
      await run();

      expect(mockEnsureSandboxUserRoles).toHaveBeenCalledTimes(2);
      expect(mockEnsureSandboxUserRoles).toHaveBeenCalledWith(
        "u-boss",
        "org-1",
        ["admin"],
      );
      expect(mockEnsureSandboxUserRoles).toHaveBeenCalledWith(
        "u-sup",
        "org-1",
        ["agent"],
      );
    });

    it("reports an applying_pack step and ends at the full step count", async () => {
      await run();

      const patches = mockSet.mock.calls.map(
        ([patch]) => patch as Record<string, unknown>,
      );
      expect(patches.some((p) => p.currentStep === "applying_pack")).toBe(true);
      // 2 members + admin + org + tenant + sync + pack, no modules.
      expect(patches.find((p) => "totalSteps" in p)?.totalSteps).toBe(7);
      expect(lastProgressUpdate()).toMatchObject({
        status: "completed",
        completedSteps: 7,
      });
    });

    it("records the pack and its version on the completed audit entry", async () => {
      mockWriteAuditEntry.mockClear();
      const result = await run();

      expect(mockWriteAuditEntry).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          tenantId: result.tenantId,
          action: "sandbox.provisioning_completed",
          metadata: expect.objectContaining({
            pack: "own-config-pack",
            packVersion: "3",
          }),
        }),
      );
    });

    it("does nothing pack-related when no pack was asked for", async () => {
      await run(null);

      expect(mockLoadPack).not.toHaveBeenCalled();
      expect(mockApplyPack).not.toHaveBeenCalled();
      expect(mockEnsureSandboxUserRoles).not.toHaveBeenCalled();
      const inserted = mockValues.mock.calls[0]?.[0] as Record<string, unknown>;
      expect("demoPack" in inserted).toBe(false);
    });

    it("fails the job with the first validation problem, before creating any organisation, when the pack does not validate", async () => {
      mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
      mockLoadPack.mockRejectedValue(
        new PackLoadError([
          { file: "pack.json", message: "version: required" },
        ]),
      );

      await expect(
        processSandboxProvisioningJob({
          id: "job-1",
          data: {
            orgName: "Acme Sandbox",
            trialDays: 14,
            installCoreModules: false,
            requestedBy: "admin-1",
            pack: "own-config-pack",
          },
        }),
      ).rejects.toThrow("SANDBOX_PACK_INVALID: pack.json: version: required");

      expect(mockCreateOrg).not.toHaveBeenCalled();
      expect(mockDeleteOrg).not.toHaveBeenCalled();
      expect(lastProgressUpdate()).toMatchObject({
        status: "failed",
        error: expect.stringContaining("SANDBOX_PACK_INVALID"),
      });
    });

    it("rolls the sandbox back, and names the pack on the failure audit, when the pack apply fails", async () => {
      mockWriteAuditEntry.mockClear();
      mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
      mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });
      mockLoadPack.mockResolvedValue(PACK);
      mockApplyPack.mockRejectedValue(
        new Error("pack apply failed: no such state"),
      );

      await expect(
        processSandboxProvisioningJob({
          id: "job-1",
          data: {
            orgName: "Acme Sandbox",
            trialDays: 14,
            installCoreModules: false,
            requestedBy: "admin-1",
            pack: "own-config-pack",
          },
        }),
      ).rejects.toThrow(
        'SANDBOX_PACK_APPLY_FAILED: "own-config-pack" did not apply',
      );

      expect(mockDeleteOrg).toHaveBeenCalledWith("org-1");
      expect(mockRunOrgDirectorySync).not.toHaveBeenCalled();
      // The engine's own text (a database message, a slice of pack content) goes to the log, not the progress screen.
      const shown = lastProgressUpdate();
      expect(shown).toMatchObject({ status: "failed" });
      expect(String(shown.error)).not.toContain("no such state");
      expect(mockWriteAuditEntry).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: "sandbox.provisioning_failed",
          metadata: expect.objectContaining({
            pack: "own-config-pack",
            rolledBack: true,
          }),
        }),
      );
    });

    describe("when the tenant row cannot be deleted because the pack's rows block it", () => {
      const failAfterApply = async () => {
        mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
        mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });
        mockLoadPack.mockResolvedValue(PACK);
        mockApplyPack.mockRejectedValue(new Error("engine failed"));
        // Teams, services and the like hold foreign keys to tenants that do not cascade.
        mockDeleteWhere.mockRejectedValueOnce(
          new Error("violates foreign key constraint teams_tenant_id_fkey"),
        );
        await processSandboxProvisioningJob({
          id: "job-1",
          data: {
            orgName: "Acme Sandbox",
            trialDays: 14,
            installCoreModules: false,
            requestedBy: "admin-1",
            pack: "own-config-pack",
          },
        }).catch(() => undefined);
      };
      const rolledBackFlag = () =>
        mockSet.mock.calls
          .map(([patch]) => patch as Record<string, unknown>)
          .find((p) => "rolledBack" in p)?.rolledBack;

      it("hands the sandbox to the tenant purge, marks the organisation as gone, and still reports a clean rollback", async () => {
        await failAfterApply();

        expect(mockDeleteOrg).toHaveBeenCalledWith("org-1");
        expect(handOffSets).toEqual([
          expect.objectContaining({
            status: "deleted",
            deletionScheduledAt: expect.any(Date),
            identityCleanupAt: expect.any(Date),
          }),
        ]);
        expect(mockInvalidateTenantStatusCache).toHaveBeenCalledWith(
          expect.any(String),
        );
        expect(mockPurgeAdd).toHaveBeenCalledWith(
          "purge",
          { tenantId: expect.any(String) },
          expect.objectContaining({
            delay: 0,
            jobId: expect.stringMatching(/^tenant-purge-/),
          }),
        );
        expect(rolledBackFlag()).toBe(true);
      });

      it("reports the rollback as not done, leaving the breadcrumb, when the hand-off fails too", async () => {
        mockPurgeAdd.mockRejectedValue(new Error("redis down"));

        await failAfterApply();

        expect(rolledBackFlag()).toBe(false);
      });

      it("reports it as not done when the tenant is no longer active, so the hand-off matches nothing", async () => {
        handOffMatches = [];

        await failAfterApply();

        expect(mockPurgeAdd).not.toHaveBeenCalled();
        expect(rolledBackFlag()).toBe(false);
      });
    });

    it("rolls the sandbox back when a persona cannot be given its role, rather than reporting it ready", async () => {
      mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
      mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });
      mockLoadPack.mockResolvedValue(PACK);
      mockApplyPack.mockResolvedValue(APPLIED);
      mockEnsureSandboxUserRoles.mockResolvedValue(false);

      await expect(
        processSandboxProvisioningJob({
          id: "job-1",
          data: {
            orgName: "Acme Sandbox",
            trialDays: 14,
            installCoreModules: false,
            requestedBy: "admin-1",
            pack: "own-config-pack",
          },
        }),
      ).rejects.toThrow("SANDBOX_PACK_ROLE_GRANT_FAILED: 2 of the pack's");

      expect(mockDeleteOrg).toHaveBeenCalledWith("org-1");
      expect(lastProgressUpdate()).toMatchObject({ status: "failed" });
    });
  });

  describe("installCoreModules (#1365)", () => {
    const run = async (
      installCoreModules?: boolean,
    ): Promise<{ tenantId: string }> => {
      mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
      mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });
      return processSandboxProvisioningJob({
        id: "job-1",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
          ...(installCoreModules === undefined ? {} : { installCoreModules }),
        },
      });
    };

    it("skips the module install, the sample-record seed, and the seeding_modules progress step when false (#1367 S1)", async () => {
      mockInstallCoreModulesForSandbox.mockClear();
      mockSeedAllModulesData.mockClear();
      const result = await run(false);
      expect(mockInstallCoreModulesForSandbox).not.toHaveBeenCalled();
      expect(mockSeedAllModulesData).not.toHaveBeenCalled();
      expect(mockCreateHumanUser).toHaveBeenCalledTimes(3);
      expect(mockRunOrgDirectorySync).toHaveBeenCalledWith(
        result.tenantId,
        expect.anything(),
        "admin-1",
      );
      const progressPatches = mockSet.mock.calls.map(
        ([patch]) => patch as Record<string, unknown>,
      );
      expect(
        progressPatches.some((p) => p.currentStep === "seeding_modules"),
      ).toBe(false);
      expect(progressPatches.find((p) => "totalSteps" in p)?.totalSteps).toBe(
        6,
      );
      expect(lastProgressUpdate().completedSteps).toBe(6);
    });

    it("installs the core modules, seeds data, and reports seeding_modules when true", async () => {
      mockInstallCoreModulesForSandbox.mockClear();
      mockSeedAllModulesData.mockClear();
      await run(true);
      expect(mockInstallCoreModulesForSandbox).toHaveBeenCalledTimes(1);
      expect(mockSeedAllModulesData).toHaveBeenCalledTimes(1);
      const progressPatches = mockSet.mock.calls.map(
        ([patch]) => patch as Record<string, unknown>,
      );
      expect(
        progressPatches.some((p) => p.currentStep === "seeding_modules"),
      ).toBe(true);
      expect(progressPatches.find((p) => "totalSteps" in p)?.totalSteps).toBe(
        7,
      );
      expect(lastProgressUpdate().completedSteps).toBe(7);
    });

    it("installs the core modules when installCoreModules is omitted (queued before the option existed) (#1367 S5)", async () => {
      mockInstallCoreModulesForSandbox.mockClear();
      mockSeedAllModulesData.mockClear();
      await run(undefined);
      expect(mockInstallCoreModulesForSandbox).toHaveBeenCalledTimes(1);
      expect(mockSeedAllModulesData).toHaveBeenCalledTimes(1);
      const progressPatches = mockSet.mock.calls.map(
        ([patch]) => patch as Record<string, unknown>,
      );
      expect(
        progressPatches.some((p) => p.currentStep === "seeding_modules"),
      ).toBe(true);
    });

    it.each([true, false])(
      "records the choice (%s) on the completed audit entry",
      async (value) => {
        mockWriteAuditEntry.mockClear();
        const result = await run(value);
        expect(mockWriteAuditEntry).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            tenantId: result.tenantId,
            action: "sandbox.provisioning_completed",
            metadata: expect.objectContaining({ installCoreModules: value }),
          }),
        );
      },
    );

    it.each([0, "", "false", null])(
      "skips only for a literal false: %j installs",
      async (garbled) => {
        mockInstallCoreModulesForSandbox.mockClear();
        mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(1));
        mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });
        await processSandboxProvisioningJob({
          id: "job-1",
          data: {
            orgName: "Acme Sandbox",
            trialDays: 14,
            requestedBy: "admin-1",
            // A payload the typed producer can never send; the worker must still fail safe.
            installCoreModules: garbled as unknown as boolean,
          },
        });
        expect(mockInstallCoreModulesForSandbox).toHaveBeenCalledTimes(1);
      },
    );

    it("records the choice on a failed job's audit entry too", async () => {
      mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(0));
      mockReturning.mockRejectedValueOnce(new Error("duplicate key value"));
      mockWriteAuditEntry.mockClear();
      await expect(
        processSandboxProvisioningJob({
          id: "job-6",
          data: {
            orgName: "Acme Sandbox",
            trialDays: 14,
            installCoreModules: false,
            requestedBy: "admin-1",
          },
        }),
      ).rejects.toThrow("duplicate key value");
      expect(mockWriteAuditEntry).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: "sandbox.provisioning_failed",
          metadata: expect.objectContaining({ installCoreModules: false }),
        }),
      );
    });
  });

  it("gives each new sandbox its own random 16-hex login key, unrelated to its name (R13)", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(1));
    mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });

    await processSandboxProvisioningJob({
      id: "job-1",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });
    await processSandboxProvisioningJob({
      id: "job-2",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    const inserted = mockValues.mock.calls.map(
      (c) => (c as unknown as [{ loginKey?: string; slug?: string }])[0],
    );
    const keys = inserted.map((row) => row.loginKey);
    expect(keys).toHaveLength(2);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(keys[0]).not.toBe(keys[1]);
    // Nothing about the name or the slug leads to it.
    for (const row of inserted) {
      expect(row.slug).toBeDefined();
      expect(row.loginKey).not.toContain("acme");
      expect(row.slug).not.toContain(row.loginKey as string);
    }
  });

  it("still completes the job when storeSandboxHandoverCredentials fails (review finding, PR #805) -- a Redis blip on the last step must not fail an otherwise-successful run", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(0));
    mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "admin-user" });
    mockStoreSandboxHandoverCredentials.mockRejectedValueOnce(
      new Error("redis unavailable"),
    );

    const result = await processSandboxProvisioningJob({
      id: "job-handover-fail",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(result.tenantId).toEqual(expect.any(String));
    const finalUpdate = lastProgressUpdate();
    expect(finalUpdate.status).toBe("completed");
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.provisioning_completed" }),
    );
  });

  it("still seeds the directory sync and completes even when module install/data-seed partially fails", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(0));
    mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "admin-user" });
    mockInstallCoreModulesForSandbox.mockResolvedValueOnce({
      succeeded: ["helpdesk"],
      failed: [{ slug: "crm", error: "boom" }],
    });

    const result = await processSandboxProvisioningJob({
      id: "job-8",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(mockSeedAllModulesData).toHaveBeenCalledWith(
      result.tenantId,
      ["helpdesk"],
      expect.any(Array),
    );
    expect(mockRunOrgDirectorySync).toHaveBeenCalled();
    const finalUpdate = lastProgressUpdate();
    expect(finalUpdate.status).toBe("completed");
  });

  it("registers every seeded account as a tenant member, so they can be mentioned before signing in", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
    let n = 0;
    mockCreateHumanUser.mockImplementation(() =>
      Promise.resolve({ ok: true, userId: `user-${++n}` }),
    );

    await processSandboxProvisioningJob({
      id: "job-members",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(tenantUserInserts).toHaveLength(1);
    expect(tenantUserInserts[0]).toEqual([
      expect.objectContaining({
        userId: "user-1",
        displayName: "Olivia Smith",
      }),
      expect.objectContaining({ userId: "user-2", displayName: "Member0 Doe" }),
      expect.objectContaining({ userId: "user-3", displayName: "Member1 Doe" }),
    ]);
  });

  it("still completes when registering the members fails (membership checks fall back to the Zitadel org)", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(1));
    mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });
    mockWithTenantContext.mockImplementationOnce(() =>
      Promise.reject(new Error("db blip")),
    );

    await processSandboxProvisioningJob({
      id: "job-members-fail",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(lastProgressUpdate().status).toBe("completed");
    // The failed insert's error (which carries the seeded emails) is never logged.
    expect(JSON.stringify(mockLoggerWarn.mock.calls)).not.toContain("@");
  });

  it("retries a seeded account's email on a Zitadel uniqueness conflict", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(0));
    mockCreateHumanUser
      .mockResolvedValueOnce({ ok: false, conflict: true }) // admin, attempt 0
      .mockResolvedValueOnce({ ok: true, userId: "admin-user" }); // admin, attempt 1

    const result = await processSandboxProvisioningJob({
      id: "job-2",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(mockCreateHumanUser).toHaveBeenCalledTimes(2);
    // The username follows the email candidate, so a suffixed retry gets a matching
    // username (usernames are instance-unique, like emails).
    expect(mockCreateHumanUser).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        email: "olivia.smith@localhost",
        username: "olivia.smith",
      }),
    );
    expect(mockCreateHumanUser).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        email: "olivia.smith1@localhost",
        username: "olivia.smith1",
      }),
    );
    expect(result.adminEmail).toBe("olivia.smith1@localhost");
  });

  it("gives every seeded account its own password, and hands over the one Zitadel has", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(4));
    mockCreateHumanUser
      .mockResolvedValueOnce({ ok: false, conflict: true }) // admin, attempt 0
      .mockResolvedValue({ ok: true, userId: "user-x" });

    const result = await processSandboxProvisioningJob({
      id: "job-pw",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    const sent = mockCreateHumanUser.mock.calls.map(
      ([input]) => (input as { password: string }).password,
    );
    // A retry after a clash keeps the account's password; each account gets a new one.
    expect(sent[0]).toBe(sent[1]);
    const perAccount = sent.slice(1);
    expect(new Set(perAccount).size).toBe(5); // 1 admin + 4 members

    const [, handover] = mockStoreSandboxHandoverCredentials.mock.calls[0] as [
      string,
      { seededAccounts: { password: string }[] },
    ];
    expect(handover.seededAccounts.map((a) => a.password)).toEqual(perAccount);
    expect(result.seededAccountCount).toBe(5);
  });

  it("continues provisioning other members when one member account fails after retries, and reports the failure count", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
    mockCreateHumanUser
      .mockResolvedValueOnce({ ok: true, userId: "admin-user" }) // admin
      .mockResolvedValue({ ok: false, conflict: true }); // every member attempt fails

    const result = await processSandboxProvisioningJob({
      id: "job-3",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(result.seededAccountCount).toBe(1); // admin only
    expect(result.failedAccountCount).toBe(2);
    expect(mockRunOrgDirectorySync).toHaveBeenCalled();
  });

  // R3 sign-in: without a project grant + authorization, Zitadel refuses the seeded accounts'
  // sign-in (APP-asb43).
  it("grants the project to the new org before creating accounts, then authorizes admin as admin and members as user", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
    mockCreateHumanUser
      .mockResolvedValueOnce({ ok: true, userId: "admin-user" })
      .mockResolvedValueOnce({ ok: true, userId: "member-0" })
      .mockResolvedValueOnce({ ok: true, userId: "member-1" });

    const result = await processSandboxProvisioningJob({
      id: "job-grant",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(mockGrantProjectToOrg).toHaveBeenCalledWith("org-1");
    expect(mockGrantProjectToOrg.mock.invocationCallOrder[0]).toBeLessThan(
      mockCreateHumanUser.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mockAuthorizeUser.mock.calls).toEqual([
      ["admin-user", "org-1", ["admin"]],
      ["member-0", "org-1", ["user"]],
      ["member-1", "org-1", ["user"]],
    ]);
    expect(result.seededAccountCount).toBe(3);
    expect(result.failedAccountCount).toBe(0);
  });

  it("rolls the sandbox back when the project can't be granted to the org", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(1));
    mockGrantProjectToOrg.mockResolvedValue(false);

    await expect(
      processSandboxProvisioningJob({
        id: "job-grant-fail",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
        },
      }),
    ).rejects.toThrow("SANDBOX_PROJECT_GRANT_FAILED");

    expect(mockCreateHumanUser).not.toHaveBeenCalled();
    expect(mockDeleteOrg).toHaveBeenCalledWith("org-1");
    expect(lastProgressUpdate().error).toContain(
      "SANDBOX_PROJECT_GRANT_FAILED",
    );
  });

  it("rolls the sandbox back when the admin account can't be authorized", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(1));
    mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "admin-user" });
    mockAuthorizeUser.mockResolvedValue(false);

    await expect(
      processSandboxProvisioningJob({
        id: "job-authz-fail",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
        },
      }),
    ).rejects.toThrow("SANDBOX_ADMIN_AUTHORIZATION_FAILED");

    expect(mockDeleteOrg).toHaveBeenCalledWith("org-1");
    expect(mockDelete).toHaveBeenCalled();
    const rolledBackCall = mockSet.mock.calls.find(
      ([patch]) => "rolledBack" in (patch as Record<string, unknown>),
    );
    expect(rolledBackCall?.[0]).toMatchObject({ rolledBack: true });
  });

  it("records rolledBack: false in sandbox_provisioning_jobs when org deletion fails (#829)", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(1));
    mockGrantProjectToOrg.mockResolvedValue(false);
    mockDeleteOrg.mockResolvedValue(false);

    await expect(
      processSandboxProvisioningJob({
        id: "job-rollback-fail",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
        },
      }),
    ).rejects.toThrow("SANDBOX_PROJECT_GRANT_FAILED");

    const rolledBackCall = mockSet.mock.calls.find(
      ([patch]) => "rolledBack" in (patch as Record<string, unknown>),
    );
    expect(rolledBackCall?.[0]).toMatchObject({ rolledBack: false });
  });

  it("counts a member that can't be authorized as failed and leaves it out of the handover", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(2));
    mockCreateHumanUser
      .mockResolvedValueOnce({ ok: true, userId: "admin-user" })
      .mockResolvedValueOnce({ ok: true, userId: "member-0" })
      .mockResolvedValueOnce({ ok: true, userId: "member-1" });
    mockAuthorizeUser.mockImplementation((userId: string) =>
      Promise.resolve(userId !== "member-0"),
    );

    const result = await processSandboxProvisioningJob({
      id: "job-member-authz",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(result.seededAccountCount).toBe(2);
    expect(result.failedAccountCount).toBe(1);
    const handover = mockStoreSandboxHandoverCredentials.mock.calls[0]?.[1] as
      | { seededAccounts: { email: string }[] }
      | undefined;
    expect(
      handover?.seededAccounts.some((a) => a.email.startsWith("member0.")),
    ).toBe(false);
    expect(handover?.seededAccounts).toHaveLength(2);
  });

  it("throws and audits sandbox.provisioning_failed when the admin account can never be created", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(0));
    mockCreateHumanUser.mockResolvedValue({ ok: false, conflict: true });

    await expect(
      processSandboxProvisioningJob({
        id: "job-4",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
        },
      }),
    ).rejects.toThrow("SANDBOX_ADMIN_ACCOUNT_CREATE_FAILED");

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: expect.any(String),
        action: "sandbox.provisioning_failed",
        actorId: "admin-1",
        metadata: expect.objectContaining({ rolledBack: true }),
      }),
    );
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();
    expect(mockRunOrgDirectorySync).not.toHaveBeenCalled();

    // T8: a failure partway through still durably records where it got to.
    const finalUpdate = lastProgressUpdate();
    expect(finalUpdate.status).toBe("failed");
    expect(finalUpdate.error).toContain("SANDBOX_ADMIN_ACCOUNT_CREATE_FAILED");

    // T11: the org was created before the admin-account step failed, and the tenant row
    // was inserted before that -- both must be rolled back automatically.
    expect(mockDeleteOrg).toHaveBeenCalledWith("org-1");
    expect(mockDelete).toHaveBeenCalled();

    // The job row's result_tenant_id references the tenant (FK, no ON DELETE action): it
    // must be cleared before the tenant delete, or that delete fails on the FK.
    const clearIndex = mockSet.mock.calls.findIndex(
      ([patch]) =>
        (patch as { resultTenantId?: unknown }).resultTenantId === null,
    );
    expect(clearIndex).toBeGreaterThanOrEqual(0);
    expect(mockSet.mock.invocationCallOrder[clearIndex]).toBeLessThan(
      mockDelete.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({ rolledBack: true }),
      }),
    );
  });

  it("throws when the Zitadel org can never be created (every name candidate conflicts), and still writes a failure audit entry (security review fix)", async () => {
    mockCreateOrg.mockResolvedValue({ ok: false, conflict: true });

    await expect(
      processSandboxProvisioningJob({
        id: "job-5",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
        },
      }),
    ).rejects.toThrow("SANDBOX_ORG_CREATE_FAILED");

    expect(mockInsert).not.toHaveBeenCalled();
    // Previously this path threw before any tenantId existed and before the try block
    // began, so a failure here left zero audit trace -- fixed by generating tenantId
    // upfront and wrapping org creation in the same try/catch as everything else.
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: expect.any(String),
        action: "sandbox.provisioning_failed",
        actorId: "admin-1",
        metadata: expect.objectContaining({
          zitadelOrgId: null,
          rolledBack: true,
        }),
      }),
    );

    // T11: no org was ever created and no tenant row was ever inserted -- nothing to
    // roll back, trivially "rolled back".
    expect(mockDeleteOrg).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("writes a failure audit entry when the tenant insert itself throws (e.g. a slug collision)", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(0));
    mockReturning.mockRejectedValueOnce(new Error("duplicate key value"));

    await expect(
      processSandboxProvisioningJob({
        id: "job-6",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
        },
      }),
    ).rejects.toThrow("duplicate key value");

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "sandbox.provisioning_failed",
        actorId: "admin-1",
        metadata: expect.objectContaining({
          zitadelOrgId: "org-1",
          rolledBack: true,
        }),
      }),
    );
    expect(mockCreateHumanUser).not.toHaveBeenCalled();

    // T11: the org was created before the tenant insert failed -- it must still be
    // rolled back even though the tenant row never ended up existing.
    expect(mockDeleteOrg).toHaveBeenCalledWith("org-1");
    // The tenant row never existed (insert itself threw), so there is nothing to delete.
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("leaves the tenant row in place when org deletion fails during rollback, so it (and its zitadel_org_id) remain a manual-cleanup breadcrumb", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(0));
    mockCreateHumanUser.mockResolvedValue({ ok: false, conflict: true });
    mockDeleteOrg.mockResolvedValue(false);

    await expect(
      processSandboxProvisioningJob({
        id: "job-7",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
        },
      }),
    ).rejects.toThrow("SANDBOX_ADMIN_ACCOUNT_CREATE_FAILED");

    expect(mockDeleteOrg).toHaveBeenCalledWith("org-1");
    // Org deletion failed -- the tenant row must NOT be deleted, so it (plus its
    // zitadel_org_id) remains as the manual-cleanup breadcrumb instead of orphaning a
    // live Zitadel org with zero local trace of it.
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "sandbox.provisioning_failed",
        metadata: expect.objectContaining({
          zitadelOrgId: "org-1",
          rolledBack: false,
        }),
      }),
    );
  });

  // PR #859 review [C]: this write sits inside the try whose catch rolls the sandbox back.
  it("keeps a fully built sandbox when the platform-admin audit record fails", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(1));
    mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });
    mockRecordPlatformAdminAction.mockRejectedValueOnce(new Error("db down"));

    const result = await processSandboxProvisioningJob({
      id: "job-t16",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(result.zitadelOrgId).toBe("org-1");
    expect(mockDeleteOrg).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.provisioning_completed" }),
    );
    expect(mockWriteAuditEntry).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "sandbox.provisioning_failed" }),
    );
  });

  // admin_audit_log is RLS-protected and the worker connects as app_user: an audit write on
  // the plain connection is rejected every time, so it must go through withTenantContext.
  it("writes the completed audit entry inside the new tenant's context", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(1));
    mockCreateHumanUser.mockResolvedValue({ ok: true, userId: "user-x" });

    const result = await processSandboxProvisioningJob({
      id: "job-ctx-ok",
      data: { orgName: "Acme Sandbox", trialDays: 14, requestedBy: "admin-1" },
    });

    expect(mockWithTenantContext).toHaveBeenCalledWith(
      result.tenantId,
      expect.any(Function),
    );
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      mockTenantTx,
      expect.objectContaining({
        tenantId: result.tenantId,
        action: "sandbox.provisioning_completed",
      }),
    );
  });

  it("writes the failed audit entry inside the tenant context too, even after rollback", async () => {
    mockGenerateSandboxOrgTemplate.mockReturnValue(makeTemplate(0));
    mockCreateOrg.mockResolvedValue({ ok: false, conflict: false });

    await expect(
      processSandboxProvisioningJob({
        id: "job-ctx-fail",
        data: {
          orgName: "Acme Sandbox",
          trialDays: 14,
          requestedBy: "admin-1",
        },
      }),
    ).rejects.toThrow("SANDBOX_ORG_CREATE_FAILED");

    const failedCall = mockWriteAuditEntry.mock.calls.find(
      ([, entry]) =>
        (entry as { action?: string }).action === "sandbox.provisioning_failed",
    );
    expect(failedCall?.[0]).toBe(mockTenantTx);
    expect(mockWithTenantContext).toHaveBeenCalledWith(
      (failedCall?.[1] as { tenantId?: string }).tenantId,
      expect.any(Function),
    );
  });
});
