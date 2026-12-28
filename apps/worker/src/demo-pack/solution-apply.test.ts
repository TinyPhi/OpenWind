import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  automationRuleContentHash,
  PackApplyError,
  scheduleRuleContentHash,
  stableContentHash,
} from "./apply-config.js";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "owner-user-1";
const ACTOR_SUB = "pa-99";

// Track all mock DB state across calls.
const mockState = {
  tenant: {
    isSandbox: false,
    config: { installed_modules: [] as unknown[] },
    zitadelOrgId: "org-1" as string | null,
  },
  ownerExists: true,
  packVersionRow: null as {
    appliedVersion: number;
    rowHashes: Record<string, string>;
    appliedBy?: string | null;
  } | null,
  automationRows: [] as Array<{
    id: string;
    name: string;
    isEnabled: boolean;
    triggerType: string;
    triggerConfig: Record<string, unknown>;
    conditions: unknown;
    actions: unknown[];
    priority: number;
    updatedAt?: Date;
  }>,
  scheduleRows: [] as Array<{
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
    updatedAt?: Date;
  }>,
  entityTypesRows: [] as Array<{ id: string; name: string }>,
  workflowRow: null as { id: string; initialState: string | null } | null,
  executeCalls: [] as unknown[],
  onLock: null as (() => void) | null,
  executeImpl: null as ((query: unknown) => unknown) | null,
  trackCounts: "on",
  insertedTables: [] as string[],
  updatedTables: [] as string[],
  upsertedPackVersion: null as Record<string, unknown> | null,
  platformAuditRows: [] as Array<{ id: string }>,
};

const mockRecordPlatformAdminAction = vi.fn().mockResolvedValue(undefined);
const mockWriteAuditEntry = vi.fn().mockResolvedValue(undefined);
const mockExecuteRawInTenantContext = vi.fn().mockResolvedValue(undefined);
const mockLoggerError = vi.fn();
const mockLoggerInfo = vi.fn();
const mockReadUserRoles = vi.fn();
const mockReadUserState = vi.fn();

const TABLE_NAMES = {
  tenants: "tenants",
  tenantUsers: "tenantUsers",
  tenantPackVersions: "tenantPackVersions",
  platformAdminAuditLog: "platformAdminAuditLog",
  automationRules: "automationRules",
  scheduleRules: "scheduleRules",
  entityTypes: "entityTypes",
} as const;

function makeTx() {
  return {
    execute: async (query: unknown) => {
      mockState.executeCalls.push(query);
      if (JSON.stringify(query).includes("SHOW track_counts")) {
        return [{ track_counts: mockState.trackCounts }];
      }
      return mockState.executeImpl ? mockState.executeImpl(query) : [];
    },
    select: () => ({
      from: (table: string) => ({
        where: () => {
          const rows = () => {
            if (table === TABLE_NAMES.tenants) return [mockState.tenant];
            if (table === TABLE_NAMES.tenantUsers)
              return mockState.ownerExists ? [{ userId: OWNER_ID }] : [];
            if (table === TABLE_NAMES.tenantPackVersions)
              return mockState.packVersionRow ? [mockState.packVersionRow] : [];
            if (table === TABLE_NAMES.platformAdminAuditLog)
              return mockState.platformAuditRows;
            if (table === TABLE_NAMES.automationRules)
              return mockState.automationRows;
            if (table === TABLE_NAMES.scheduleRules)
              return mockState.scheduleRows;
            if (table === TABLE_NAMES.entityTypes)
              return mockState.entityTypesRows;
            if (table === "workflows")
              return mockState.workflowRow ? [mockState.workflowRow] : [];
            return [];
          };
          const p = Promise.resolve(rows());
          return Object.assign(p, {
            limit: async () => rows(),
          });
        },
      }),
    }),
    insert: (table: string) => {
      mockState.insertedTables.push(table);
      return {
        values: (vals: Record<string, unknown>) => {
          if (table === TABLE_NAMES.tenantPackVersions) {
            mockState.upsertedPackVersion = vals;
            return {
              onConflictDoUpdate: async () => {
                mockState.upsertedPackVersion = vals;
              },
            };
          }
          return Promise.resolve([{ id: "new-id" }]);
        },
      };
    },
    update: (table: string) => {
      mockState.updatedTables.push(table);
      return {
        set: () => ({
          where: async () => undefined,
        }),
      };
    },
  };
}

vi.mock("@platform/db", () => ({
  // Recorded like any other statement: tests below count what ran inside the transaction.
  lockTenantPackWrites: (tx: { execute: (q: unknown) => Promise<unknown> }) => {
    mockState.onLock?.();
    return tx.execute("pg_advisory_xact_lock");
  },
  tenants: "tenants",
  tenantUsers: "tenantUsers",
  tenantPackVersions: "tenantPackVersions",
  platformAdminAuditLog: "platformAdminAuditLog",
  automationRules: "automationRules",
  scheduleRules: "scheduleRules",
  entityTypes: "entityTypes",
  db: {
    transaction: async (
      fn: (tx: ReturnType<typeof makeTx>) => Promise<unknown>,
    ) => fn(makeTx()),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [mockState.tenant],
        }),
      }),
    }),
  },
  executeRawInTenantContext: (...args: unknown[]) =>
    mockExecuteRawInTenantContext(...args),
  recordPlatformAdminAction: (...args: unknown[]) =>
    mockRecordPlatformAdminAction(...args),
  withPlatformAdminContext: async (
    fn: (tx: ReturnType<typeof makeTx>) => Promise<unknown>,
  ) => fn(makeTx()),
  withTenantContext: async (
    _tenantId: string,
    fn: (tx: ReturnType<typeof makeTx>) => Promise<unknown>,
  ) => fn(makeTx()),
  entityFields: "entityFields",
  entityInstances: "entityInstances",
  workflows: "workflows",
  workflowTransitions: "workflowTransitions",
  onCallSchedules: "onCallSchedules",
  services: "services",
  teams: "teams",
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
    error: (...args: unknown[]) => mockLoggerError(...args),
  },
}));

vi.mock("@platform/config", () => ({
  env: { SCHEDULE_MIN_INTERVAL_MINUTES: 15 },
}));

vi.mock("@platform/scheduler", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const templateSchema = actual["TemplateSchema"] as Record<string, unknown>;
  return {
    ...actual,
    TemplateSchema: {
      ...templateSchema,
      parse: (value: unknown) => value,
    },
    validateScheduleRuleRefs: vi.fn().mockResolvedValue([]),
  };
});

vi.mock("../sandbox-module-data-seed.js", () => ({
  suppressOutboxEventsWrittenByThisTransaction: vi.fn(),
}));

import {
  applyPack,
  assertApplicableTenant,
  realTenantGuardSql,
  diffTableStats,
  TRACK_COUNTS_OFF_MESSAGE,
} from "./apply.js";
import type { LoadedPack } from "./loader.js";

function solutionPack(
  version: number,
  actions: unknown[] = [
    { type: "webhook", config: { url: "https://ok.test" } },
  ],
): LoadedPack {
  return {
    dir: "/tmp/sol",
    manifest: {
      id: "acme-sol",
      version,
      title: "Acme Solution",
      vertical: "ops",
      mode: "solution",
      rngSeed: 1,
      requiresModules: [],
      personas: [],
      outboundActions: [{ type: "webhook", target: "https://ok.test" }],
    },
    configSql: [],
    plan: {
      entities: [],
      teams: [],
      services: [],
      onCallSchedules: [],
      scheduleRules: [],
      automationRules: [
        {
          name: "Auto Hook",
          enabled: true,
          trigger: "workflow.transitioned",
          triggerConfig: { to: "closed" },
          actions,
          priority: 1,
        },
      ],
    },
    verify: null,
    demoGuide: null,
  };
}

describe("solution pack apply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.tenant = {
      isSandbox: false,
      config: { installed_modules: [] },
      zitadelOrgId: "org-1",
    };
    mockReadUserRoles.mockResolvedValue({
      rolesByUserId: new Map([[OWNER_ID, ["admin"]]]),
      complete: true,
    });
    mockReadUserState.mockResolvedValue({
      complete: true,
      state: "USER_STATE_ACTIVE",
    });
    mockState.ownerExists = true;
    mockState.packVersionRow = null;
    mockState.automationRows = [];
    mockState.scheduleRows = [];
    mockState.entityTypesRows = [];
    mockState.workflowRow = null;
    mockState.executeCalls = [];
    mockState.executeImpl = null;
    mockState.onLock = null;
    mockState.trackCounts = "on";
    mockState.insertedTables = [];
    mockState.updatedTables = [];
    mockState.upsertedPackVersion = null;
    mockState.platformAuditRows = [];
  });

  it("enforces mode gate: solution refuses sandbox, demo refuses real", async () => {
    mockState.tenant.isSandbox = true;
    await expect(
      assertApplicableTenant(TENANT_ID, [], "solution"),
    ).rejects.toThrow("solution packs only apply to real tenants");

    mockState.tenant.isSandbox = false;
    await expect(assertApplicableTenant(TENANT_ID, [], "demo")).rejects.toThrow(
      "demo packs only apply to sandboxes",
    );
  });

  it("does not count a nested list entry as an installed module (#1547)", async () => {
    mockState.tenant.config.installed_modules = [["crm"]];
    await expect(
      assertApplicableTenant(TENANT_ID, ["crm"], "solution"),
    ).rejects.toThrow("required modules not installed: crm");

    mockState.tenant.config.installed_modules = ["crm"];
    await expect(
      assertApplicableTenant(TENANT_ID, ["crm"], "solution"),
    ).resolves.toBeUndefined();
  });

  it("builds a NOT is_sandbox guard SQL for solution mode and validates UUID", () => {
    const sql = realTenantGuardSql(TENANT_ID);
    expect(sql).toContain("NOT is_sandbox");
    expect(sql).toContain(TENANT_ID);
    expect(() => realTenantGuardSql("not-a-uuid")).toThrow();
  });

  it("refuses solution apply when ownerUserId is missing", async () => {
    await expect(
      applyPack(solutionPack(1), { tenantId: TENANT_ID, actorSub: ACTOR_SUB }),
    ).rejects.toThrow("--owner");
  });

  it("refuses solution apply when actorSub is missing", async () => {
    await expect(
      applyPack(solutionPack(1), {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
      }),
    ).rejects.toThrow("--actor");
  });

  it("re-applies the applied version, audit backfill included, without asking Zitadel", async () => {
    // The stored owner, not this run's --owner, is who applied the version (review of #1527).
    mockState.packVersionRow = {
      appliedVersion: 1,
      rowHashes: {},
      appliedBy: "stored-owner",
    };
    mockState.platformAuditRows = [];
    mockReadUserRoles.mockRejectedValue(new Error("zitadel unreachable"));
    const opts = {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    };

    const result = await applyPack(solutionPack(1), opts);

    expect(result.skipped).toBe(true);
    expect(mockReadUserRoles).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          version: 1,
          ownerUserId: "stored-owner",
          backfilled: true,
          backfilledBy: ACTOR_SUB,
        }),
      }),
      expect.anything(),
    );

    // A new version still needs the owner's role, and fails closed without Zitadel.
    await expect(applyPack(solutionPack(2), opts)).rejects.toThrow(
      "zitadel unreachable",
    );
    expect(mockState.upsertedPackVersion).toBeNull();
  });

  it("treats re-applying the same version as a no-op and backfills missing platform audit entry", async () => {
    // 1. Audit already present -> no-op, no audit write.
    mockState.packVersionRow = { appliedVersion: 1, rowHashes: {} };
    mockState.platformAuditRows = [{ id: "audit-1" }];
    const result = await applyPack(solutionPack(1), {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    });
    expect(result.skipped).toBe(true);
    expect(mockState.insertedTables).toEqual([]);
    expect(mockState.updatedTables).toEqual([]);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();

    // 2. Prior run committed apply but platform audit write failed -> retry backfills it.
    mockState.platformAuditRows = [];
    const retryResult = await applyPack(solutionPack(1), {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    });
    expect(retryResult.skipped).toBe(true);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).toHaveBeenCalledTimes(1);
    expect(mockRecordPlatformAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({
        actorSub: ACTOR_SUB,
        action: "pack.applied",
        targetTenantId: TENANT_ID,
        metadata: expect.objectContaining({
          packId: "acme-sol",
          version: 1,
          mode: "solution",
          backfilled: true,
        }),
      }),
      expect.anything(),
    );
  });

  it("dry-run writes nothing to config tables, version table, or audit logs", async () => {
    const result = await applyPack(solutionPack(1), {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
      dryRun: true,
    });
    expect(result.dryRun).toBe(true);
    expect(result.notes).toBeUndefined();
    expect(result.configPreview).toEqual([]);
    expect(result.plannedChanges).toEqual([
      { kind: "automation_rule", name: "Auto Hook", action: "add" },
    ]);
    expect(result.outboundActions).toEqual(["webhook:https://ok.test"]);
    expect(mockState.insertedTables).toEqual([]);
    expect(mockState.updatedTables).toEqual([]);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();
    expect(mockExecuteRawInTenantContext).not.toHaveBeenCalled();
  });

  it("writes both platform_admin_audit_log and admin_audit_log on completed apply", async () => {
    const result = await applyPack(solutionPack(1), {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    });
    expect(result.skipped).toBe(false);
    expect(mockState.insertedTables).toContain(TABLE_NAMES.automationRules);
    expect(mockState.insertedTables).toContain(TABLE_NAMES.tenantPackVersions);
    expect(mockWriteAuditEntry).toHaveBeenCalledTimes(1);
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: TENANT_ID,
        actorId: ACTOR_SUB,
        action: "pack.applied",
        metadata: expect.objectContaining({
          packId: "acme-sol",
          version: 1,
          mode: "solution",
          operatorActorSub: ACTOR_SUB,
        }),
      }),
    );
    expect(mockRecordPlatformAdminAction).toHaveBeenCalledWith(
      {
        actorSub: ACTOR_SUB,
        action: "pack.applied",
        targetTenantId: TENANT_ID,
        metadata: {
          packId: "acme-sol",
          version: 1,
          mode: "solution",
          ownerUserId: OWNER_ID,
        },
      },
      expect.anything(),
    );
  });

  it("on upgrade, updates unchanged row and refuses/reports same-second tenant-edited row", async () => {
    const originalActions = [
      { type: "webhook", config: { url: "https://ok.test" } },
    ];
    const hashV1 = automationRuleContentHash({
      isEnabled: true,
      triggerType: "workflow.transitioned",
      triggerConfig: { to: "closed" },
      conditions: null,
      actions: originalActions,
      priority: 1,
    });

    // Unchanged row upgrades cleanly.
    mockState.packVersionRow = {
      appliedVersion: 1,
      rowHashes: { "automation_rule:Auto Hook": hashV1 },
    };
    mockState.automationRows = [
      {
        id: "rule-1",
        name: "Auto Hook",
        isEnabled: true,
        triggerType: "workflow.transitioned",
        triggerConfig: { to: "closed" },
        conditions: null,
        actions: originalActions,
        priority: 1,
      },
    ];
    const v2Actions = [
      { type: "webhook", config: { url: "https://ok.test" } },
      { type: "set_field", config: { field: "status", value: "done" } },
    ];
    const okUpgrade = await applyPack(solutionPack(2, v2Actions), {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    });
    expect(okUpgrade.plannedChanges).toEqual([
      { kind: "automation_rule", name: "Auto Hook", action: "update" },
    ]);
    expect(okUpgrade.refusedEdits).toEqual([]);
    expect(mockState.updatedTables).toContain(TABLE_NAMES.automationRules);

    // Same-second 1-field edit (priority changed 1 -> 2, same updatedAt) is caught by hash.
    mockState.insertedTables = [];
    mockState.updatedTables = [];
    mockState.upsertedPackVersion = null;
    mockWriteAuditEntry.mockClear();
    mockRecordPlatformAdminAction.mockClear();
    const now = new Date("2026-12-24T12:00:00.000Z");
    mockState.automationRows = [
      {
        id: "rule-1",
        name: "Auto Hook",
        isEnabled: true,
        triggerType: "workflow.transitioned",
        triggerConfig: { to: "closed" },
        conditions: null,
        actions: originalActions,
        priority: 2,
        updatedAt: now,
      },
    ];
    await expect(
      applyPack(solutionPack(2, v2Actions), {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
        now,
      }),
    ).rejects.toThrow("modified by the tenant");
    expect(mockState.updatedTables).toEqual([]);
    // appliedVersion stays at v1; only lastError is recorded by the catch handler.
    expect(mockState.upsertedPackVersion).toMatchObject({
      appliedVersion: 1,
      lastError: "PackApplyError",
    });
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();
  });

  it("computes deterministic hashes independent of key order", () => {
    expect(stableContentHash({ a: 1, b: 2 })).toBe(
      stableContentHash({ b: 2, a: 1 }),
    );
  });

  it("rejects version downgrades (v2 -> v1) with PackApplyError", async () => {
    mockState.packVersionRow = { appliedVersion: 2, rowHashes: {} };
    await expect(
      applyPack(solutionPack(1), {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toBeInstanceOf(PackApplyError);
    await expect(
      applyPack(solutionPack(1), {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow("cannot downgrade");
    expect(mockState.insertedTables).toEqual([]);
    expect(mockState.updatedTables).toEqual([]);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();
  });

  it("does not run config SQL on downgrade or tenant-edited row; runs it inside tx on clean apply", async () => {
    const packWithSql = (version: number) => {
      const p = solutionPack(version);
      p.configSql = [
        {
          file: "001_test.sql",
          sql: "INSERT INTO some_config (tenant_id) VALUES ('{TENANT_ID}');",
        },
      ];
      return p;
    };

    // 1. Downgrade: config SQL must not execute.
    mockState.packVersionRow = { appliedVersion: 2, rowHashes: {} };
    await expect(
      applyPack(packWithSql(1), {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow("cannot downgrade");
    expect(mockExecuteRawInTenantContext).not.toHaveBeenCalled();
    expect(mockState.executeCalls).toEqual([]);

    // 2. Tenant-edited row: config SQL must not execute.
    const originalActions = [
      { type: "webhook", config: { url: "https://ok.test" } },
    ];
    const hashV1 = automationRuleContentHash({
      isEnabled: true,
      triggerType: "workflow.transitioned",
      triggerConfig: { to: "closed" },
      conditions: null,
      actions: originalActions,
      priority: 1,
    });
    mockState.packVersionRow = {
      appliedVersion: 1,
      rowHashes: { "automation_rule:Auto Hook": hashV1 },
    };
    mockState.automationRows = [
      {
        id: "rule-1",
        name: "Auto Hook",
        isEnabled: true,
        triggerType: "workflow.transitioned",
        triggerConfig: { to: "closed" },
        conditions: null,
        actions: originalActions,
        priority: 99,
      },
    ];
    await expect(
      applyPack(packWithSql(2), {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow("rolled back");
    expect(mockExecuteRawInTenantContext).not.toHaveBeenCalled();
    // Only the two tenant pack locks ran (the apply's, then the one recording last_error); no
    // config SQL executed.
    expect(mockState.executeCalls).toEqual([
      "pg_advisory_xact_lock",
      "pg_advisory_xact_lock",
    ]);
    // appliedVersion stays at v1 and completed audit entries must not be written when edits are refused.
    expect(mockState.upsertedPackVersion).toMatchObject({
      appliedVersion: 1,
      lastError: "PackApplyError",
    });
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();

    // 3. Clean apply: config SQL executes inside the guarded tx (not via executeRawInTenantContext).
    mockState.packVersionRow = null;
    mockState.automationRows = [];
    mockState.executeCalls = [];
    await applyPack(packWithSql(1), {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    });
    expect(mockExecuteRawInTenantContext).not.toHaveBeenCalled();
    // Advisory lock + 1 config SQL statement + the platform audit entry's own lock (#1526).
    expect(mockState.executeCalls).toHaveLength(3);
  });

  it("dry-run runs each config file with its guards in the apply tx, previews row changes, then rolls back", async () => {
    const pack = solutionPack(1);
    pack.configSql = [
      {
        path: "config/001_types.sql",
        sql: "INSERT INTO some_config (tenant_id) VALUES ('{TENANT_ID}'); UPDATE other_config SET x = 1;",
      },
      { path: "config/002_empty.sql", sql: "  \n" },
    ];
    // pg_stat_xact_user_tables before and after the file.
    const stats = [
      [
        {
          schemaname: "public",
          relname: "some_config",
          n_tup_ins: "0",
          n_tup_upd: "0",
          n_tup_del: "0",
        },
      ],
      [
        {
          schemaname: "public",
          relname: "some_config",
          n_tup_ins: "3",
          n_tup_upd: "0",
          n_tup_del: "0",
        },
        {
          schemaname: "public",
          relname: "other_config",
          n_tup_ins: "0",
          n_tup_upd: "2",
          n_tup_del: "0",
        },
      ],
    ];
    mockState.executeImpl = (query) =>
      JSON.stringify(query).includes("pg_stat_xact_user_tables")
        ? (stats.shift() ?? [])
        : [];

    const result = await applyPack(pack, {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
      dryRun: true,
    });
    expect(result.configPreview).toEqual([
      {
        file: "config/001_types.sql",
        tables: [
          { table: "public.other_config", inserted: 0, updated: 2, deleted: 0 },
          { table: "public.some_config", inserted: 3, updated: 0, deleted: 0 },
        ],
      },
      { file: "config/002_empty.sql", tables: [] },
    ]);
    // Advisory lock, track_counts, timeouts, stats, the file wrapped in both guards, stats: all in the apply tx.
    const executed = mockState.executeCalls.map((q) => JSON.stringify(q));
    expect(executed).toHaveLength(6);
    expect(executed[1]).toContain("SHOW track_counts");
    expect(executed[2]).toContain("statement_timeout");
    expect(executed[2]).toContain("lock_timeout");
    expect(executed[4]).toContain("NOT is_sandbox");
    expect(executed[4]).toContain(`'${TENANT_ID}'::uuid`);
    expect(executed[4]).toContain("current_setting('app.tenant_id', true)");
    expect(mockLoggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        actorSub: ACTOR_SUB,
        ownerUserId: OWNER_ID,
        dryRun: true,
      }),
      "solution pack dry run",
    );
    expect(mockExecuteRawInTenantContext).not.toHaveBeenCalled();
    expect(mockState.insertedTables).toEqual([]);
    expect(mockState.upsertedPackVersion).toBeNull();
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();
  });

  it("reports a config SQL failure during dry-run and writes nothing, not even last_error", async () => {
    const pack = solutionPack(1);
    pack.configSql = [
      {
        path: "config/001_bad.sql",
        sql: "INSERT INTO missing_table VALUES (1);",
      },
    ];
    mockState.executeImpl = (query) => {
      if (JSON.stringify(query).includes("missing_table")) {
        throw Object.assign(new Error("relation does not exist"), {
          code: "42P01",
        });
      }
      return [];
    };

    await expect(
      applyPack(pack, {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
        dryRun: true,
      }),
    ).rejects.toThrow(
      "dry-run: config/001_bad.sql failed: Error (SQLSTATE 42P01): relation does not exist — nothing was written",
    );
    expect(mockState.insertedTables).toEqual([]);
    expect(mockState.upsertedPackVersion).toBeNull();
    expect(mockLoggerError).not.toHaveBeenCalled();
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    expect(mockRecordPlatformAdminAction).not.toHaveBeenCalled();
  });

  it.each(["off", undefined])(
    "refuses the config SQL preview when track_counts is %s, and writes nothing",
    async (setting) => {
      const pack = solutionPack(1);
      pack.configSql = [
        { path: "config/001_types.sql", sql: "UPDATE some_config SET x = 1;" },
      ];
      mockState.trackCounts = setting as string;

      await expect(
        applyPack(pack, {
          tenantId: TENANT_ID,
          ownerUserId: OWNER_ID,
          actorSub: ACTOR_SUB,
          dryRun: true,
        }),
      ).rejects.toThrow(TRACK_COUNTS_OFF_MESSAGE);
      const executed = mockState.executeCalls.map((q) => JSON.stringify(q));
      expect(executed.some((q) => q.includes("some_config"))).toBe(false);
      expect(mockState.upsertedPackVersion).toBeNull();
      expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    },
  );

  it("diffs pg_stat_xact_user_tables reads into per-table row changes", () => {
    const row = (relname: string, ins: string, upd: string, del: string) => ({
      schemaname: "public",
      relname,
      n_tup_ins: ins,
      n_tup_upd: upd,
      n_tup_del: del,
    });
    expect(
      diffTableStats(
        [row("a", "1", "0", "0"), row("b", "0", "0", "0")],
        [
          row("a", "1", "0", "0"),
          row("b", "0", "1", "4"),
          row("c", "2", "0", "0"),
        ],
      ),
    ).toEqual([
      { table: "public.b", inserted: 0, updated: 1, deleted: 4 },
      { table: "public.c", inserted: 2, updated: 0, deleted: 0 },
    ]);
    expect(diffTableStats([], [])).toEqual([]);
  });

  it("refuses an --owner who is a member but not a tenant admin, and fails closed", async () => {
    const opts = {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    };

    mockReadUserRoles.mockResolvedValue({
      rolesByUserId: new Map([[OWNER_ID, ["agent"]]]),
      complete: true,
    });
    await expect(applyPack(solutionPack(1), opts)).rejects.toThrow(
      `owner "${OWNER_ID}" is not an admin of tenant ${TENANT_ID}`,
    );

    // An incomplete list cannot prove the role, even if it shows it.
    mockReadUserRoles.mockResolvedValue({
      rolesByUserId: new Map([[OWNER_ID, ["admin"]]]),
      complete: false,
    });
    await expect(applyPack(solutionPack(1), opts)).rejects.toThrow(
      "could not read the tenant's roles from Zitadel",
    );

    mockState.tenant.zitadelOrgId = null;
    await expect(
      applyPack(solutionPack(1), { ...opts, dryRun: true }),
    ).rejects.toThrow("has no Zitadel organisation");

    expect(mockReadUserRoles).toHaveBeenCalledWith("org-1");
    expect(mockState.insertedTables).toEqual([]);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it.each([
    ["deactivated", "USER_STATE_INACTIVE"],
    ["locked", "USER_STATE_LOCKED"],
  ])(
    "refuses a %s --owner who still holds the admin grant",
    async (_name, state) => {
      mockReadUserState.mockResolvedValue({ complete: true, state });
      await expect(
        applyPack(solutionPack(1), {
          tenantId: TENANT_ID,
          ownerUserId: OWNER_ID,
          actorSub: ACTOR_SUB,
        }),
      ).rejects.toThrow(
        `owner "${OWNER_ID}" is not an active Zitadel user (state: ${state})`,
      );
      expect(mockReadUserState).toHaveBeenCalledWith(OWNER_ID);
      expect(mockState.insertedTables).toEqual([]);
      expect(mockWriteAuditEntry).not.toHaveBeenCalled();
    },
  );

  it("refuses an --owner Zitadel no longer knows, and fails closed when the state cannot be read", async () => {
    const opts = {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    };
    mockReadUserState.mockResolvedValue({ complete: true, state: null });
    await expect(applyPack(solutionPack(1), opts)).rejects.toThrow(
      `owner "${OWNER_ID}" is not an active Zitadel user (state: not found)`,
    );

    mockReadUserState.mockResolvedValue({ complete: false });
    await expect(
      applyPack(solutionPack(1), { ...opts, dryRun: true }),
    ).rejects.toThrow(
      `could not read the state of --owner "${OWNER_ID}" from Zitadel`,
    );
    expect(mockState.insertedTables).toEqual([]);
    expect(mockWriteAuditEntry).not.toHaveBeenCalled();
  });

  it("accepts an --owner holding the admin role", async () => {
    await applyPack(solutionPack(1), {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    });
    expect(mockReadUserRoles).toHaveBeenCalledWith("org-1");
    expect(mockReadUserState).toHaveBeenCalledWith(OWNER_ID);
    expect(mockState.insertedTables).toContain("automationRules");
  });

  it("writes nothing when the owner is erased before the lock is granted", async () => {
    // Stands in for an erasure that committed while the apply waited for the lock (#1729).
    mockState.onLock = () => {
      mockState.ownerExists = false;
    };
    await expect(
      applyPack(solutionPack(1), {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow("no longer a member");
    expect(mockState.upsertedPackVersion).toBeNull();
    expect(mockState.insertedTables).toEqual([]);
  });

  it("does not recreate a managed automation rule the tenant deleted, and applies the rest", async () => {
    const hashV1 = automationRuleContentHash({
      isEnabled: true,
      triggerType: "workflow.transitioned",
      triggerConfig: { to: "closed" },
      conditions: null,
      actions: [{ type: "webhook", config: { url: "https://ok.test" } }],
      priority: 1,
    });
    mockState.packVersionRow = {
      appliedVersion: 1,
      rowHashes: { "automation_rule:Auto Hook": hashV1 },
    };
    mockState.automationRows = [];

    const result = await applyPack(solutionPack(2), {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    });

    expect(result.skippedRows).toEqual([
      {
        kind: "automation_rule",
        name: "Auto Hook",
        reason:
          "archived or deleted by the tenant since the previous pack apply",
      },
    ]);
    expect(result.plannedChanges).toEqual([]);
    expect(mockState.insertedTables).not.toContain("automationRules");
    // Applied, and the row stays managed under its previous hash.
    expect(mockState.upsertedPackVersion).toMatchObject({
      appliedVersion: 2,
      rowHashes: { "automation_rule:Auto Hook": hashV1 },
    });
    expect(mockWriteAuditEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: expect.objectContaining({
          skippedRows: result.skippedRows,
        }),
      }),
    );
  });

  it("does not recreate a managed schedule rule the tenant archived", async () => {
    const entityTypeId = "22222222-2222-4222-8222-222222222222";
    const workflowId = "33333333-3333-4333-8333-333333333333";
    mockState.entityTypesRows = [{ id: entityTypeId, name: "Task" }];
    mockState.workflowRow = { id: workflowId, initialState: "open" };
    mockState.packVersionRow = {
      appliedVersion: 1,
      rowHashes: { "schedule_rule:Daily Check": "previous-hash" },
    };
    // The archived row has deleted_at set, so the live-row lookup finds nothing.
    mockState.scheduleRows = [];

    const pack = solutionPack(2);
    pack.plan.automationRules = [];
    pack.plan.scheduleRules = [
      {
        name: "Daily Check",
        cron: "0 9 * * *",
        timezone: "UTC",
        type: "Task",
        catchUp: false,
        template: { title: "Daily check", due_days: 1, remark: "Scheduled" },
      },
    ];

    const result = await applyPack(pack, {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
      dryRun: true,
    });
    expect(result.skippedRows).toEqual([
      {
        kind: "schedule_rule",
        name: "Daily Check",
        reason:
          "archived or deleted by the tenant since the previous pack apply",
      },
    ]);
    expect(result.plannedChanges).toEqual([]);
    expect(result.scheduleRules).toBe(0);
  });

  it("reports a managed rule a later version drops as orphaned and keeps managing it", async () => {
    mockState.packVersionRow = {
      appliedVersion: 1,
      rowHashes: {
        "automation_rule:Old Hook": "hash-old",
        "schedule_rule:Old Check": "hash-sched",
      },
    };
    const pack = solutionPack(2);

    const dry = await applyPack(pack, {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
      dryRun: true,
    });
    expect(dry.orphanedRows).toEqual([
      { kind: "automation_rule", name: "Old Hook" },
      { kind: "schedule_rule", name: "Old Check" },
    ]);

    const applied = await applyPack(pack, {
      tenantId: TENANT_ID,
      ownerUserId: OWNER_ID,
      actorSub: ACTOR_SUB,
    });
    expect(applied.orphanedRows).toEqual(dry.orphanedRows);
    expect(mockState.updatedTables).toEqual([]);
    expect(mockState.upsertedPackVersion).toMatchObject({
      appliedVersion: 2,
      rowHashes: expect.objectContaining({
        "automation_rule:Old Hook": "hash-old",
        "schedule_rule:Old Check": "hash-sched",
      }),
    });
  });

  it("refuses schedule_rules overwrite on same-second 1-field edit", async () => {
    const entityTypeId = "22222222-2222-4222-8222-222222222222";
    const workflowId = "33333333-3333-4333-8333-333333333333";
    mockState.entityTypesRows = [{ id: entityTypeId, name: "Task" }];
    mockState.workflowRow = { id: workflowId, initialState: "open" };

    const originalTemplate = {
      title: "Daily check",
      due_days: 1,
      remark: "Scheduled",
    };
    const hashV1 = scheduleRuleContentHash({
      description: null,
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      entityTypeId,
      workflowId,
      template: originalTemplate,
      status: "active",
      catchUp: false,
    });

    const now = new Date("2026-12-24T12:00:00.000Z");
    mockState.packVersionRow = {
      appliedVersion: 1,
      rowHashes: { "schedule_rule:Daily Check": hashV1 },
    };
    // Same-second 1-field edit: catchUp flipped false -> true.
    mockState.scheduleRows = [
      {
        id: "sched-1",
        name: "Daily Check",
        description: null,
        cronExpr: "0 9 * * *",
        timezone: "UTC",
        entityTypeId,
        workflowId,
        template: originalTemplate,
        status: "active",
        catchUp: true,
        updatedAt: now,
      },
    ];

    const pack = solutionPack(2);
    pack.plan.automationRules = [];
    pack.plan.scheduleRules = [
      {
        name: "Daily Check",
        cron: "0 10 * * *",
        timezone: "UTC",
        type: "Task",
        catchUp: false,
        template: originalTemplate,
      },
    ];

    await expect(
      applyPack(pack, {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
        now,
      }),
    ).rejects.toThrow(
      'schedule_rule "Daily Check": row was modified by the tenant since the previous pack apply',
    );
    expect(mockState.updatedTables).toEqual([]);
  });

  it("refuses overwriting an existing unmanaged row with the same name when expectedHash is undefined", async () => {
    mockState.packVersionRow = { appliedVersion: 1, rowHashes: {} };
    mockState.automationRows = [
      {
        id: "tenant-rule-1",
        name: "Auto Hook",
        isEnabled: true,
        triggerType: "workflow.transitioned",
        triggerConfig: { to: "closed" },
        conditions: null,
        actions: [{ type: "webhook", config: { url: "https://ok.test" } }],
        priority: 1,
      },
    ];

    await expect(
      applyPack(solutionPack(2), {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow(
      'automation_rule "Auto Hook": existing row is not managed by this pack',
    );
    expect(mockState.updatedTables).toEqual([]);
  });

  it("logs logger.error when persisting last_error after a failed apply", async () => {
    const pack = solutionPack(1);
    pack.plan.automationRules = [];
    pack.plan.scheduleRules = [
      {
        name: "Missing Type Rule",
        cron: "0 9 * * *",
        timezone: "UTC",
        type: "DoesNotExist",
        catchUp: false,
        template: { title: "Check", due_days: 1, remark: "Scheduled" },
      },
    ];
    await expect(
      applyPack(pack, {
        tenantId: TENANT_ID,
        ownerUserId: OWNER_ID,
        actorSub: ACTOR_SUB,
      }),
    ).rejects.toThrow("is missing or has no workflow");
    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        packId: "acme-sol",
        version: 1,
      }),
      "solution pack apply failed",
    );
  });
});
