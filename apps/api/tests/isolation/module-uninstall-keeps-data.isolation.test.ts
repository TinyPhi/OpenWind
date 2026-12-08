/**
 * #1252 (owner decision, 2026-12-08): uninstalling a module removes its slug from the tenant's
 * installed list and nothing else. Real Postgres: the module's entity types, workflows and records
 * must all still be there afterwards, and uninstalling again changes nothing.
 *
 * Nothing else reads that list, so the module's automation rules also keep running (review of
 * #1282). The second block installs the real helpdesk module, uninstalls it, checks its rules are
 * still enabled, then installs it again and checks nothing was duplicated.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityTypes,
  entityFields,
  entityInstances,
  workflows,
  automationRules,
} from "@platform/db";
import { createEntityType, createEntity } from "@platform/entity-engine";
import { createWorkflow, addWorkflowState } from "@platform/workflow-engine";
import { ModuleService } from "../../src/services/module-service.js";

const TENANT = "aaaaaaaa-1252-4000-a000-000000000001";
const REAL_TENANT = "aaaaaaaa-1252-4000-a000-000000000002";
const SLUG = "helpdesk";
const ADMIN = "u-1252-admin";

let typeId: string;
let workflowId: string;
let instanceId: string;

async function installedModules(): Promise<string[]> {
  const [row] = await db
    .select({ config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, TENANT));
  const list = (row?.config as Record<string, unknown> | null)?.[
    "installed_modules"
  ];
  return Array.isArray(list) ? (list as string[]) : [];
}

async function dataCounts(): Promise<Record<string, number>> {
  const types = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(eq(entityTypes.id, typeId));
  const flows = await db
    .select({ id: workflows.id })
    .from(workflows)
    .where(eq(workflows.tenantId, TENANT));
  const records = await db
    .select({ id: entityInstances.id })
    .from(entityInstances)
    .where(eq(entityInstances.tenantId, TENANT));
  return {
    entityTypes: types.length,
    workflows: flows.length,
    records: records.length,
  };
}

beforeAll(async () => {
  await sweepTenant(TENANT);
  await sweepTenant(REAL_TENANT);
  await db
    .insert(tenants)
    .values({
      id: TENANT,
      name: "#1252",
      slug: `uninstall-${TENANT}`,
      config: { installed_modules: [SLUG, "crm"] },
    })
    .onConflictDoNothing();
  await db
    .update(tenants)
    .set({ config: { installed_modules: [SLUG, "crm"] } })
    .where(eq(tenants.id, TENANT));

  typeId = (
    await createEntityType(db, TENANT, {
      name: `uninstall_ticket_${Date.now()}`,
      plural: "uninstall_tickets",
      allowCustomFields: true,
    })
  ).id;
  workflowId = (
    await withTenantContext(TENANT, (tx) =>
      createWorkflow(tx, TENANT, ADMIN, {
        entityTypeId: typeId,
        name: "Uninstall keeps data",
        initialState: "open",
      }),
    )
  ).id;
  await withTenantContext(TENANT, (tx) =>
    addWorkflowState(
      tx,
      TENANT,
      workflowId,
      { userId: ADMIN, isGlobalAdmin: true },
      { name: "open", label: "Open", isTerminal: false },
    ),
  );
  instanceId = (
    await withTenantContext(TENANT, (tx) =>
      createEntity(tx, TENANT, {
        entityTypeId: typeId,
        fields: { title: "Uninstall keeps data" },
        createdBy: ADMIN,
        workflowId,
        currentState: "open",
      }),
    )
  ).id;
});

async function sweepTenant(tenantId: string): Promise<void> {
  // Sweep every tenant table, retrying so foreign keys resolve in any order, then the type and
  // the tenant. A fixed tenant id means a crashed run must not leave rows for the next one.
  // Fields hang off the types, which carry the tenant id, so they go first.
  await db.execute(sql`
    DELETE FROM entity_fields WHERE entity_type_id IN
      (SELECT id FROM entity_types WHERE tenant_id = ${tenantId})
  `);
  const tables = await db.execute<{ table_name: string }>(sql`
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_name = c.table_name AND t.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
      AND t.table_type = 'BASE TABLE' AND c.table_name <> 'tenants'
  `);
  for (let pass = 0; pass < 4; pass++) {
    for (const { table_name } of tables) {
      await db
        .execute(
          sql`DELETE FROM ${sql.identifier(table_name)} WHERE tenant_id = ${tenantId}`,
        )
        .catch((err: unknown) => {
          // An append-only table refuses the delete; say so rather than leave rows silently.
          if (pass === 3) {
            console.warn(`sweep: could not clear ${table_name}`, String(err));
          }
        });
    }
  }
}

afterAll(async () => {
  await sweepTenant(TENANT);
  await sweepTenant(REAL_TENANT);
  await db.delete(entityFields).where(eq(entityFields.entityTypeId, typeId));
  await db.delete(entityTypes).where(eq(entityTypes.id, typeId));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
  await db.delete(tenants).where(eq(tenants.id, REAL_TENANT));
});

describe("ModuleService.uninstallModule — keeps the module's data (#1252)", () => {
  it("removes only the slug from the installed list", async () => {
    expect(await installedModules()).toEqual([SLUG, "crm"]);
    await ModuleService.uninstallModule(TENANT, SLUG);
    expect(await installedModules()).toEqual(["crm"]);
  });

  it("leaves the entity type, the workflow and the record in place", async () => {
    expect(await dataCounts()).toEqual({
      entityTypes: 1,
      workflows: 1,
      records: 1,
    });
    const [record] = await db
      .select({ id: entityInstances.id, deletedAt: entityInstances.deletedAt })
      .from(entityInstances)
      .where(eq(entityInstances.id, instanceId));
    expect(record?.deletedAt).toBeNull();
  });

  it("is idempotent: uninstalling again changes nothing", async () => {
    const before = await dataCounts();
    await ModuleService.uninstallModule(TENANT, SLUG);
    expect(await installedModules()).toEqual(["crm"]);
    expect(await dataCounts()).toEqual(before);
  });

  it("keeps the data when the last module is uninstalled", async () => {
    await ModuleService.uninstallModule(TENANT, "crm");
    expect(await installedModules()).toEqual([]);
    expect((await dataCounts())["records"]).toBe(1);
  });
});

async function realCounts(): Promise<{
  entityTypes: number;
  workflows: number;
  rules: number;
  enabledRules: number;
}> {
  const types = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(eq(entityTypes.tenantId, REAL_TENANT));
  const flows = await db
    .select({ id: workflows.id })
    .from(workflows)
    .where(eq(workflows.tenantId, REAL_TENANT));
  const rules = await db
    .select({ id: automationRules.id, isEnabled: automationRules.isEnabled })
    .from(automationRules)
    .where(eq(automationRules.tenantId, REAL_TENANT));
  return {
    entityTypes: types.length,
    workflows: flows.length,
    rules: rules.length,
    enabledRules: rules.filter((r) => r.isEnabled).length,
  };
}

async function realInstalled(): Promise<string[]> {
  const [row] = await db
    .select({ config: tenants.config })
    .from(tenants)
    .where(eq(tenants.id, REAL_TENANT));
  const list = (row?.config as Record<string, unknown> | null)?.[
    "installed_modules"
  ];
  return Array.isArray(list) ? (list as string[]) : [];
}

describe("uninstall and reinstall of the real helpdesk module (#1252)", () => {
  let afterInstall: Awaited<ReturnType<typeof realCounts>>;

  beforeAll(async () => {
    await db
      .insert(tenants)
      .values({
        id: REAL_TENANT,
        name: "#1252 real module",
        slug: `uninstall-real-${REAL_TENANT}`,
        config: { installed_modules: [] },
      })
      .onConflictDoNothing();
    await ModuleService.installModule(REAL_TENANT, "helpdesk");
    afterInstall = await realCounts();
  });

  it("installs a module that has seeded types, workflows and enabled automation rules", () => {
    expect(afterInstall.entityTypes).toBeGreaterThan(0);
    expect(afterInstall.workflows).toBeGreaterThan(0);
    expect(afterInstall.rules).toBeGreaterThan(0);
    expect(afterInstall.enabledRules).toBeGreaterThan(0);
  });

  it("leaves the automation rules in place and still enabled after uninstall", async () => {
    await ModuleService.uninstallModule(REAL_TENANT, "helpdesk");
    expect(await realInstalled()).not.toContain("helpdesk");
    expect(await realCounts()).toEqual(afterInstall);
  });

  it("adds nothing when the module is installed again", async () => {
    await ModuleService.installModule(REAL_TENANT, "helpdesk");
    expect(await realInstalled()).toContain("helpdesk");
    expect(await realCounts()).toEqual(afterInstall);
  });
});
