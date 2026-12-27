/**
 * #1540 (ADR-022 Amendment 2 / ADR-017 Decision 5): real-Postgres coverage for listing stale
 * solution-pack owners, reassigning pack-managed schedule_rules (including template.assignedTo),
 * keeping tenant_pack_versions.applied_by as history, preserving tenant-edit hashes, writing both
 * audit logs, and enforcing tenant RLS isolation.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  db,
  entityTypes,
  platformAdminAuditLog,
  scheduleRules,
  tenantPackVersions,
  tenants,
  tenantUsers,
  withPlatformAdminContext,
  withTenantContext,
  workflows,
} from "@platform/db";
import { applyPack } from "../../src/demo-pack/apply.js";
import { scheduleRuleContentHash } from "../../src/demo-pack/apply-config.js";
import {
  listStalePackOwners,
  reassignPackOwner,
} from "../../src/demo-pack/owner-reassign.js";
import type { LoadedPack } from "../../src/demo-pack/loader.js";

const TENANT_A = "dddddddd-1540-4000-d000-00000000000a";
const TENANT_B = "dddddddd-1540-4000-d000-00000000000b";
const OWNER_OLD = "u-1540-owner-old";
const OWNER_NEW = "u-1540-owner-new";
const ACTOR = "pa-1540";
const PACK_ID = `reassign-sol-${Date.now()}`;

const zitadel = vi.hoisted(() => ({
  oldState: "USER_STATE_ACTIVE" as string | null,
}));

vi.mock("@platform/auth", () => ({
  readUserRoles: async () => ({
    complete: true,
    rolesByUserId: new Map([
      [OWNER_OLD, ["admin"]],
      [OWNER_NEW, ["admin"]],
    ]),
  }),
  readUserState: async (userId: string) => ({
    complete: true,
    state: userId === OWNER_OLD ? zitadel.oldState : "USER_STATE_ACTIVE",
  }),
}));

let entityTypeA = "";
let workflowA = "";
let entityTypeB = "";
let workflowB = "";

function makePack(version: number): LoadedPack {
  return {
    dir: "/tmp/sol-1540",
    manifest: {
      id: PACK_ID,
      version,
      title: "Reassign Solution",
      vertical: "ops",
      mode: "solution",
      rngSeed: 1,
      requiresModules: [],
      personas: [],
      outboundActions: [],
    },
    configSql: [],
    plan: {
      entities: [],
      teams: [],
      services: [],
      onCallSchedules: [],
      automationRules: [],
      scheduleRules: [
        {
          name: "Pack Rule Default Assignee",
          cron: "0 9 * * *",
          timezone: "UTC",
          type: "Reassign Item",
          catchUp: false,
          template: { title: "Check", due_days: 1, remark: "Scheduled" },
        },
      ],
    },
    verify: null,
    demoGuide: null,
  };
}

async function cleanup(): Promise<void> {
  await db
    .delete(platformAdminAuditLog)
    .where(eq(platformAdminAuditLog.targetTenantId, TENANT_A));
  for (const tid of [TENANT_A, TENANT_B]) {
    await db.execute(sql`DELETE FROM schedule_rules WHERE tenant_id = ${tid}`);
    await db.execute(
      sql`DELETE FROM tenant_pack_versions WHERE tenant_id = ${tid}`,
    );
    await db.execute(sql`DELETE FROM workflows WHERE tenant_id = ${tid}`);
    await db.execute(sql`DELETE FROM entity_types WHERE tenant_id = ${tid}`);
    await db.execute(sql`DELETE FROM tenant_users WHERE tenant_id = ${tid}`);
    await db.delete(tenants).where(eq(tenants.id, tid));
  }
}

beforeAll(async () => {
  await cleanup();
  await db.insert(tenants).values([
    {
      id: TENANT_A,
      name: "Reassign Tenant A",
      slug: `reassign-a-${Date.now()}`,
      isSandbox: false,
      zitadelOrgId: "org-reassign-a",
      config: { installed_modules: [] },
    },
    {
      id: TENANT_B,
      name: "Reassign Tenant B",
      slug: `reassign-b-${Date.now()}`,
      isSandbox: false,
      zitadelOrgId: "org-reassign-b",
      config: { installed_modules: [] },
    },
  ]);
  await db.insert(tenantUsers).values([
    { tenantId: TENANT_A, userId: OWNER_OLD, email: "old@a.test" },
    { tenantId: TENANT_A, userId: OWNER_NEW, email: "new@a.test" },
    { tenantId: TENANT_B, userId: OWNER_OLD, email: "old@b.test" },
  ]);

  const [etA] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT_A,
      name: "Reassign Item",
      plural: "Reassign Items",
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  const [wfA] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT_A,
      entityTypeId: etA!.id,
      name: "Reassign WF",
      initialState: "open",
    })
    .returning({ id: workflows.id });
  entityTypeA = etA!.id;
  workflowA = wfA!.id;

  const [etB] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT_B,
      name: "Reassign Item",
      plural: "Reassign Items",
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  const [wfB] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT_B,
      entityTypeId: etB!.id,
      name: "Reassign WF B",
      initialState: "open",
    })
    .returning({ id: workflows.id });
  entityTypeB = etB!.id;
  workflowB = wfB!.id;

  // Unmanaged rule owned by OWNER_OLD in Tenant A and a rule in Tenant B.
  await withTenantContext(TENANT_A, (tx) =>
    tx.insert(scheduleRules).values({
      tenantId: TENANT_A,
      name: "Unmanaged Rule",
      cronExpr: "0 10 * * *",
      timezone: "UTC",
      entityTypeId: entityTypeA,
      workflowId: workflowA,
      template: {
        title: "Manual",
        due_days: 1,
        remark: "R",
        assignedTo: OWNER_OLD,
      },
      status: "active",
      catchUp: false,
      createdBy: OWNER_OLD,
    }),
  );
  await withTenantContext(TENANT_B, (tx) =>
    tx.insert(scheduleRules).values({
      tenantId: TENANT_B,
      name: "Pack Rule Default Assignee",
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      entityTypeId: entityTypeB,
      workflowId: workflowB,
      template: { title: "B", due_days: 1, remark: "R", assignedTo: OWNER_OLD },
      status: "active",
      catchUp: false,
      createdBy: OWNER_OLD,
    }),
  );
});

afterAll(async () => {
  await cleanup();
});

async function expectPgError(
  fn: () => Promise<unknown>,
  pattern: RegExp,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeDefined();
  const msg = caught instanceof Error ? caught.message : String(caught);
  const causeMsg =
    caught instanceof Error && caught.cause instanceof Error
      ? caught.cause.message
      : "";
  expect(`${msg}\n${causeMsg}`).toMatch(pattern);
}

describe("solution pack owner reassignment isolation (#1540)", () => {
  it("lists only stale pack-managed rules for the target tenant and reassigns them safely", async () => {
    await applyPack(makePack(1), {
      tenantId: TENANT_A,
      ownerUserId: OWNER_OLD,
      actorSub: ACTOR,
    });

    // Deactivate the original owner in Zitadel.
    zitadel.oldState = "USER_STATE_INACTIVE";

    const report = await listStalePackOwners({
      tenantId: TENANT_A,
      packId: PACK_ID,
    });
    expect(report.staleRows).toHaveLength(1);
    expect(report.staleRows[0]).toMatchObject({
      packId: PACK_ID,
      name: "Pack Rule Default Assignee",
      currentOwner: OWNER_OLD,
      reason: "inactive",
      assignedToMatchesOwner: true,
    });

    // Simulate user erasure redacting created_by to [REDACTED] while leaving template.assignedTo.
    await withTenantContext(TENANT_A, (tx) =>
      tx
        .update(scheduleRules)
        .set({ createdBy: "[REDACTED]" })
        .where(eq(scheduleRules.name, "Pack Rule Default Assignee")),
    );

    const erasedReport = await listStalePackOwners({
      tenantId: TENANT_A,
      packId: PACK_ID,
    });
    expect(erasedReport.staleRows).toHaveLength(1);
    expect(erasedReport.staleRows[0]).toMatchObject({
      packId: PACK_ID,
      name: "Pack Rule Default Assignee",
      currentOwner: "[REDACTED]",
      reason: "erased",
      assignedToMatchesOwner: true,
    });

    const result = await reassignPackOwner({
      tenantId: TENANT_A,
      packId: PACK_ID,
      toUserId: OWNER_NEW,
      actorSub: ACTOR,
    });
    expect(result.reassignedCount).toBe(1);
    expect(result.assignedToUpdatedCount).toBe(1);

    // Pack rule moved (created_by + template.assignedTo); unmanaged & Tenant B untouched.
    const [packRuleA] = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select()
        .from(scheduleRules)
        .where(eq(scheduleRules.name, "Pack Rule Default Assignee")),
    );
    expect(packRuleA?.createdBy).toBe(OWNER_NEW);
    expect((packRuleA?.template as Record<string, unknown>)["assignedTo"]).toBe(
      OWNER_NEW,
    );

    const [unmanagedA] = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select()
        .from(scheduleRules)
        .where(eq(scheduleRules.name, "Unmanaged Rule")),
    );
    expect(unmanagedA?.createdBy).toBe(OWNER_OLD);

    const [ruleB] = await withTenantContext(TENANT_B, (tx) =>
      tx
        .select()
        .from(scheduleRules)
        .where(eq(scheduleRules.name, "Pack Rule Default Assignee")),
    );
    expect(ruleB?.createdBy).toBe(OWNER_OLD);

    // applied_by remains history (OWNER_OLD); row_hashes matches the reassigned template.
    const [ver] = await withTenantContext(TENANT_A, (tx) =>
      tx
        .select()
        .from(tenantPackVersions)
        .where(eq(tenantPackVersions.packId, PACK_ID)),
    );
    expect(ver?.appliedBy).toBe(OWNER_OLD);
    expect(ver?.rowHashes[`schedule_rule:Pack Rule Default Assignee`]).toBe(
      scheduleRuleContentHash(packRuleA!),
    );

    // Both audit logs recorded pack.owner_reassigned.
    const tenantAudits = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM admin_audit_log
          WHERE tenant_id = ${TENANT_A} AND action = 'pack.owner_reassigned'
            AND metadata ->> 'packId' = ${PACK_ID}`,
    );
    expect(Number(tenantAudits[0]?.n ?? 0)).toBe(1);

    const platformAudits = await withPlatformAdminContext((tx) =>
      tx
        .select({ action: platformAdminAuditLog.action })
        .from(platformAdminAuditLog)
        .where(eq(platformAdminAuditLog.targetTenantId, TENANT_A)),
    );
    expect(
      platformAudits.filter((a) => a.action === "pack.owner_reassigned"),
    ).toHaveLength(1);
  });

  it("enforces app_user RLS and denies platform_admin_role on pack and schedule tables", async () => {
    const crossTenantPackRows = await withTenantContext(TENANT_B, (tx) =>
      tx
        .select()
        .from(tenantPackVersions)
        .where(eq(tenantPackVersions.tenantId, TENANT_A)),
    );
    expect(crossTenantPackRows).toHaveLength(0);

    const crossTenantRuleRows = await withTenantContext(TENANT_B, (tx) =>
      tx
        .select()
        .from(scheduleRules)
        .where(eq(scheduleRules.tenantId, TENANT_A)),
    );
    expect(crossTenantRuleRows).toHaveLength(0);

    await expectPgError(
      () =>
        withPlatformAdminContext((tx) =>
          tx.execute(sql`SELECT * FROM tenant_pack_versions LIMIT 1`),
        ),
      /permission denied/i,
    );

    await expectPgError(
      () =>
        withPlatformAdminContext((tx) =>
          tx.execute(sql`SELECT * FROM schedule_rules LIMIT 1`),
        ),
      /permission denied/i,
    );
  });
});
