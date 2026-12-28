import { beforeEach, describe, expect, it, vi } from "vitest";
import { PackApplyError, scheduleRuleContentHash } from "./apply-config.js";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const PACK_ID = "acme-sol";
const OLD_OWNER = "old-owner-1";
const NEW_OWNER = "new-owner-2";
const ACTOR_SUB = "pa-99";
const ENTITY_TYPE_ID = "22222222-2222-4222-8222-222222222222";
const WORKFLOW_ID = "33333333-3333-4333-8333-333333333333";

interface ScheduleRow {
  id: string;
  name: string;
  description: string | null;
  cronExpr: string;
  timezone: string;
  entityTypeId: string;
  workflowId: string | null;
  template: Record<string, unknown>;
  status: string;
  catchUp: boolean;
  createdBy: string;
}

const mockState = {
  tenant: {
    isSandbox: false,
    config: { installed_modules: [] as unknown[] },
    zitadelOrgId: "org-1" as string | null,
  },
  memberExists: true,
  erasedWhileWaiting: false,
  versions: [] as Array<{
    packId: string;
    rowHashes: Record<string, string>;
  }>,
  scheduleRows: [] as ScheduleRow[],
  updatedScheduleSets: [] as Array<Record<string, unknown>>,
  updatedVersionSets: [] as Array<Record<string, unknown>>,
};

const mockReadUserRoles = vi.fn();
const mockReadUserState = vi.fn();
const mockWriteAuditEntry = vi.fn().mockResolvedValue(undefined);
const mockRecordPlatformAdminAction = vi.fn().mockResolvedValue(undefined);
const mockLoggerInfo = vi.fn();

function makeTx() {
  return {
    execute: async () => [],
    select: () => ({
      from: (table: string) => ({
        where: () => {
          const rows = () => {
            if (table === "tenants") return [mockState.tenant];
            if (table === "tenantUsers") {
              return mockState.memberExists ? [{ userId: NEW_OWNER }] : [];
            }
            if (table === "tenantPackVersions") return mockState.versions;
            if (table === "scheduleRules") return mockState.scheduleRows;
            return [];
          };
          const p = Promise.resolve(rows());
          return Object.assign(p, {
            limit: async () => rows(),
            for: async () => rows(),
          });
        },
      }),
    }),
    update: (table: string) => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          if (table === "scheduleRules") {
            mockState.updatedScheduleSets.push(values);
          } else if (table === "tenantPackVersions") {
            mockState.updatedVersionSets.push(values);
          }
        },
      }),
    }),
  };
}

vi.mock("@platform/db", () => ({
  // Stands in for an erasure that committed while the run waited for the lock.
  lockTenantPackWrites: () => {
    if (mockState.erasedWhileWaiting) mockState.memberExists = false;
  },
  tenants: "tenants",
  tenantUsers: "tenantUsers",
  tenantPackVersions: "tenantPackVersions",
  scheduleRules: "scheduleRules",
  platformAdminAuditLog: "platformAdminAuditLog",
  automationRules: "automationRules",
  entityFields: "entityFields",
  entityInstances: "entityInstances",
  entityTypes: "entityTypes",
  workflows: "workflows",
  workflowTransitions: "workflowTransitions",
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [mockState.tenant],
        }),
      }),
    }),
  },
  withTenantContext: async (
    _tenantId: string,
    fn: (tx: ReturnType<typeof makeTx>) => Promise<unknown>,
  ) => fn(makeTx()),
  executeRawInTenantContext: vi.fn(),
  recordPlatformAdminAction: (...args: unknown[]) =>
    mockRecordPlatformAdminAction(...args),
}));

vi.mock("@platform/auth", () => ({
  readUserRoles: (...args: unknown[]) => mockReadUserRoles(...args),
  readUserState: (...args: unknown[]) => mockReadUserState(...args),
}));

vi.mock("@platform/audit", () => ({
  writeAuditEntry: (...args: unknown[]) => mockWriteAuditEntry(...args),
}));

vi.mock("@platform/logger", () => ({
  logger: {
    info: (...args: unknown[]) => mockLoggerInfo(...args),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@platform/config", () => ({
  env: { SCHEDULE_MIN_INTERVAL_MINUTES: 15 },
}));

vi.mock("../sandbox-module-data-seed.js", () => ({
  suppressOutboxEventsWrittenByThisTransaction: vi.fn(),
}));

import {
  listStalePackOwners,
  parseManagedScheduleRuleNames,
  reassignPackOwner,
} from "./owner-reassign.js";

function makeRule(overrides: Partial<ScheduleRow> = {}): ScheduleRow {
  return {
    id: "rule-1",
    name: "Daily Check",
    description: null,
    cronExpr: "0 9 * * *",
    timezone: "UTC",
    entityTypeId: ENTITY_TYPE_ID,
    workflowId: WORKFLOW_ID,
    template: {
      title: "Daily",
      due_days: 1,
      remark: "Scheduled",
      assignedTo: OLD_OWNER,
    },
    status: "active",
    catchUp: false,
    createdBy: OLD_OWNER,
    ...overrides,
  };
}

describe("parseManagedScheduleRuleNames", () => {
  it("extracts only schedule_rule keys from row_hashes", () => {
    expect(
      parseManagedScheduleRuleNames({
        "schedule_rule:Daily Check": "h1",
        "automation_rule:Auto Hook": "h2",
        "schedule_rule:": "ignored",
        "schedule_rule:Weekly Sync": "h3",
      }),
    ).toEqual(["Daily Check", "Weekly Sync"]);
  });
});

describe("listStalePackOwners", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.tenant = {
      isSandbox: false,
      config: { installed_modules: [] },
      zitadelOrgId: "org-1",
    };
    mockState.memberExists = true;
    mockState.versions = [
      {
        packId: PACK_ID,
        rowHashes: {
          "schedule_rule:Erased Rule": "h1",
          "schedule_rule:Inactive Rule": "h2",
          "schedule_rule:Active Rule": "h3",
        },
      },
    ];
    mockState.scheduleRows = [
      makeRule({ id: "r1", name: "Erased Rule", createdBy: "[REDACTED]" }),
      makeRule({
        id: "r2",
        name: "Inactive Rule",
        createdBy: "inactive-admin",
        template: {
          title: "T",
          due_days: 1,
          remark: "R",
          assignedTo: "inactive-admin",
        },
      }),
      makeRule({
        id: "r3",
        name: "Active Rule",
        createdBy: NEW_OWNER,
        template: {
          title: "T",
          due_days: 1,
          remark: "R",
          assignedTo: NEW_OWNER,
        },
      }),
    ];
    mockReadUserRoles.mockResolvedValue({
      complete: true,
      rolesByUserId: new Map([
        ["inactive-admin", ["admin"]],
        [NEW_OWNER, ["admin"]],
      ]),
    });
    mockReadUserState.mockImplementation(async (id: string) => {
      if (id === "inactive-admin") {
        return { complete: true, state: "USER_STATE_INACTIVE" };
      }
      return { complete: true, state: "USER_STATE_ACTIVE" };
    });
  });

  it("classifies erased and inactive owners while skipping active admins", async () => {
    const report = await listStalePackOwners({ tenantId: TENANT_ID });

    expect(report.staleRows).toEqual([
      {
        packId: PACK_ID,
        kind: "schedule_rule",
        name: "Erased Rule",
        ruleId: "r1",
        currentOwner: "[REDACTED]",
        reason: "erased",
        assignedToMatchesOwner: true,
      },
      {
        packId: PACK_ID,
        kind: "schedule_rule",
        name: "Inactive Rule",
        ruleId: "r2",
        currentOwner: "inactive-admin",
        reason: "inactive",
        assignedToMatchesOwner: true,
      },
    ]);
    // [REDACTED] must never trigger a Zitadel lookup.
    expect(mockReadUserState).not.toHaveBeenCalledWith("[REDACTED]");
  });

  it("throws when an explicit packId is not applied to the tenant", async () => {
    mockState.versions = [];
    await expect(
      listStalePackOwners({ tenantId: TENANT_ID, packId: "typo-pack" }),
    ).rejects.toThrow('solution pack "typo-pack" is not applied');
  });

  it("flags an active owner's rule when template.assignedTo is no longer active", async () => {
    mockState.scheduleRows = [
      makeRule({
        id: "r-stale-assignee",
        name: "Active Rule",
        createdBy: NEW_OWNER,
        template: {
          title: "T",
          due_days: 1,
          remark: "R",
          assignedTo: "inactive-admin",
        },
      }),
    ];
    const report = await listStalePackOwners({ tenantId: TENANT_ID });
    expect(report.staleRows).toEqual([
      {
        packId: PACK_ID,
        kind: "schedule_rule",
        name: "Active Rule",
        ruleId: "r-stale-assignee",
        currentOwner: NEW_OWNER,
        reason: "inactive",
        assignedToMatchesOwner: true,
      },
    ]);
  });

  it("fails closed when Zitadel returns an incomplete role list", async () => {
    mockReadUserRoles.mockResolvedValue({
      complete: false,
      rolesByUserId: new Map(),
    });
    await expect(listStalePackOwners({ tenantId: TENANT_ID })).rejects.toThrow(
      PackApplyError,
    );
  });
});

describe("reassignPackOwner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.tenant = {
      isSandbox: false,
      config: { installed_modules: [] },
      zitadelOrgId: "org-1",
    };
    mockState.memberExists = true;
    mockState.updatedScheduleSets = [];
    mockState.updatedVersionSets = [];

    const unmodifiedRule = makeRule({
      id: "rule-clean",
      name: "Clean Rule",
      createdBy: OLD_OWNER,
    });
    const editedRule = makeRule({
      id: "rule-edited",
      name: "Edited Rule",
      createdBy: OLD_OWNER,
      cronExpr: "0 11 * * *",
    });
    const origEditedHash = scheduleRuleContentHash({
      ...editedRule,
      cronExpr: "0 9 * * *",
    });

    mockState.versions = [
      {
        packId: PACK_ID,
        rowHashes: {
          "schedule_rule:Clean Rule": scheduleRuleContentHash(unmodifiedRule),
          "schedule_rule:Edited Rule": origEditedHash,
        },
      },
    ];
    mockState.scheduleRows = [unmodifiedRule, editedRule];

    mockReadUserRoles.mockResolvedValue({
      complete: true,
      rolesByUserId: new Map([
        [NEW_OWNER, ["admin"]],
        [OLD_OWNER, ["admin"]],
      ]),
    });
    mockReadUserState.mockImplementation(async (id: string) => ({
      complete: true,
      state: id === OLD_OWNER ? "USER_STATE_LOCKED" : "USER_STATE_ACTIVE",
    }));
  });

  it("refuses missing target owner, missing actor, sandbox tenant, and inactive target", async () => {
    await expect(
      reassignPackOwner({
        tenantId: TENANT_ID,
        packId: PACK_ID,
        toUserId: " ",
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow("--to");

    await expect(
      reassignPackOwner({
        tenantId: TENANT_ID,
        packId: PACK_ID,
        toUserId: NEW_OWNER,
        actorSub: "",
      }),
    ).rejects.toThrow("--actor");

    mockState.tenant.isSandbox = true;
    await expect(
      reassignPackOwner({
        tenantId: TENANT_ID,
        packId: PACK_ID,
        toUserId: NEW_OWNER,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow("solution packs only apply to real tenants");
    mockState.tenant.isSandbox = false;

    mockReadUserState.mockResolvedValue({
      complete: true,
      state: "USER_STATE_INACTIVE",
    });
    await expect(
      reassignPackOwner({
        tenantId: TENANT_ID,
        packId: PACK_ID,
        toUserId: NEW_OWNER,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow("not an active Zitadel user");
  });

  it("moves stale rows and matching template.assignedTo, updating hash only for unmodified rows", async () => {
    const result = await reassignPackOwner({
      tenantId: TENANT_ID,
      packId: PACK_ID,
      toUserId: NEW_OWNER,
      actorSub: ACTOR_SUB,
    });

    expect(result.reassignedCount).toBe(2);
    expect(result.assignedToUpdatedCount).toBe(2);
    expect(result.fromOwners).toEqual([OLD_OWNER]);
    expect(result.rules).toEqual([
      {
        ruleId: "rule-clean",
        name: "Clean Rule",
        fromOwner: OLD_OWNER,
        reason: "locked",
        updatedAssignedTo: true,
        updatedHash: true,
      },
      {
        ruleId: "rule-edited",
        name: "Edited Rule",
        fromOwner: OLD_OWNER,
        reason: "locked",
        updatedAssignedTo: true,
        updatedHash: false,
      },
    ]);

    expect(mockState.updatedScheduleSets).toHaveLength(2);
    expect(mockState.updatedScheduleSets[0]).toMatchObject({
      createdBy: NEW_OWNER,
      template: expect.objectContaining({ assignedTo: NEW_OWNER }),
    });
    // applied_by is never included in the tenant_pack_versions update.
    expect(mockState.updatedVersionSets).toHaveLength(1);
    expect(mockState.updatedVersionSets[0]).not.toHaveProperty("appliedBy");

    const updatedHashes = mockState.updatedVersionSets[0]?.[
      "rowHashes"
    ] as Record<string, string>;
    const expectedCleanHash = scheduleRuleContentHash({
      ...mockState.scheduleRows[0]!,
      template: {
        ...mockState.scheduleRows[0]!.template,
        assignedTo: NEW_OWNER,
      },
    });
    expect(updatedHashes["schedule_rule:Clean Rule"]).toBe(expectedCleanHash);
    // Edited row keeps its original hash so future upgrades still detect the tenant edit.
    expect(updatedHashes["schedule_rule:Edited Rule"]).toBe(
      mockState.versions[0]!.rowHashes["schedule_rule:Edited Rule"],
    );

    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: TENANT_ID,
        action: "pack.owner_reassigned",
        metadata: expect.objectContaining({
          packId: PACK_ID,
          fromOwners: [OLD_OWNER],
          toOwner: NEW_OWNER,
          rowCount: 2,
          assignedToUpdatedCount: 2,
        }),
      }),
    );
    expect(mockRecordPlatformAdminAction).toHaveBeenCalledWith({
      actorSub: ACTOR_SUB,
      action: "pack.owner_reassigned",
      targetTenantId: TENANT_ID,
      metadata: {
        packId: PACK_ID,
        fromOwners: [OLD_OWNER],
        toOwner: NEW_OWNER,
        rowCount: 2,
        assignedToUpdatedCount: 2,
      },
    });
  });

  it("moves template.assignedTo after user erasure redacted created_by to [REDACTED]", async () => {
    const erasedRule = makeRule({
      id: "rule-erased",
      name: "Erased Rule",
      createdBy: "[REDACTED]",
      template: {
        title: "Daily",
        due_days: 1,
        remark: "Scheduled",
        assignedTo: "erased-old-sub",
      },
    });
    mockState.versions = [
      {
        packId: PACK_ID,
        rowHashes: {
          "schedule_rule:Erased Rule": scheduleRuleContentHash(erasedRule),
        },
      },
    ];
    mockState.scheduleRows = [erasedRule];

    const result = await reassignPackOwner({
      tenantId: TENANT_ID,
      packId: PACK_ID,
      toUserId: NEW_OWNER,
      actorSub: ACTOR_SUB,
    });

    expect(result.reassignedCount).toBe(1);
    expect(result.assignedToUpdatedCount).toBe(1);
    expect(result.fromOwners).toEqual(["[REDACTED]", "erased-old-sub"]);
    expect(mockState.updatedScheduleSets[0]).toMatchObject({
      createdBy: NEW_OWNER,
      template: expect.objectContaining({ assignedTo: NEW_OWNER }),
    });
    expect(result.rules[0]).toMatchObject({
      ruleId: "rule-erased",
      fromOwner: "[REDACTED]",
      reason: "erased",
      updatedAssignedTo: true,
      updatedHash: true,
    });
  });

  it("writes nothing when the target owner is erased before the lock is granted", async () => {
    mockState.erasedWhileWaiting = true;
    try {
      await expect(
        reassignPackOwner({
          tenantId: TENANT_ID,
          packId: PACK_ID,
          toUserId: NEW_OWNER,
          actorSub: ACTOR_SUB,
        }),
      ).rejects.toThrow("no longer a member");
    } finally {
      mockState.erasedWhileWaiting = false;
    }
    expect(mockState.updatedScheduleSets).toEqual([]);
    expect(mockState.updatedVersionSets).toEqual([]);
  });

  it("writes nothing to tables or audit logs in dry-run mode", async () => {
    const result = await reassignPackOwner({
      tenantId: TENANT_ID,
      packId: PACK_ID,
      toUserId: NEW_OWNER,
      actorSub: ACTOR_SUB,
      dryRun: true,
    });

    expect(result.dryRun).toBe(true);
    expect(result.reassignedCount).toBe(2);
    expect(mockState.updatedScheduleSets).toEqual([]);
    expect(mockState.updatedVersionSets).toEqual([]);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();
  });
});
