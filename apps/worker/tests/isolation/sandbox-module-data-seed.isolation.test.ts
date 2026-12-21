/**
 * T9 (docs/specs/multi-org-sandbox.md Phase 2). Confirms, against a real Postgres
 * instance, that running the actual sandbox module-install + data-seed pipeline
 * (apps/worker/src/sandbox-module-install.ts, sandbox-module-data-seed.ts) produces
 * real entity_instances rows that behave like any other tenant-scoped data under RLS --
 * is_sandbox gets no special-case exemption, same invariant already proven for the
 * tenant row itself (apps/api/tests/isolation/sandbox-provisioning.isolation.test.ts).
 *
 * Uses a real Postgres database (no mocks).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  tenants,
  tenantModuleVersions,
  syncModuleCatalog,
  entityTypes,
  entityFields,
  entityInstances,
  workflows,
  workflowStates,
  workflowTransitions,
  workflowEvents,
  automationRules,
  withTenantContext,
} from "@platform/db";
import { installCoreModulesForSandbox } from "../../src/sandbox-module-install.js";
import { seedAllModulesData } from "../../src/sandbox-module-data-seed.js";

const SANDBOX_TENANT = "dddddddd-0099-4000-d000-000000000099";
const OTHER_TENANT = "cccccccc-0099-4000-c000-000000000099";

const SEEDED_ADMIN = "395069484982800201";
let installedSlugs: string[] = [];

beforeAll(async () => {
  // ADR-005 Amendment 1: the catalog is normally synced by run-migrations (migration_user).
  // This suite connects as a superuser in CI, so it syncs the same source of truth itself.
  await syncModuleCatalog(db);

  await db.insert(tenants).values([
    {
      id: SANDBOX_TENANT,
      name: "Isolation Module-Data-Seed Tenant",
      slug: `isolation-module-data-seed-${Date.now()}`,
      isSandbox: true,
    },
    {
      id: OTHER_TENANT,
      name: "Isolation Module-Data-Seed Other Tenant",
      slug: `isolation-module-data-seed-other-${Date.now()}`,
    },
  ]);

  // A sandbox always seeds its admin account (sandbox-provisioning-worker.ts), which owns the
  // workflows and receives the records; with nobody to assign, a module isn't seeded at all
  // (docs/specs/mandatory-ticket-fields.md R4).
  const result = await installCoreModulesForSandbox(
    SANDBOX_TENANT,
    SEEDED_ADMIN,
  );
  installedSlugs = result.succeeded;
  await seedAllModulesData(SANDBOX_TENANT, installedSlugs, [SEEDED_ADMIN]);
}, 60_000);

afterAll(async () => {
  // FK-safe order: workflow_events -> entity_instances/workflow_transitions/
  // workflow_states -> workflows/entity_fields -> entity_types -> tenants.
  await db
    .delete(workflowEvents)
    .where(eq(workflowEvents.tenantId, SANDBOX_TENANT));
  await db
    .delete(entityInstances)
    .where(eq(entityInstances.tenantId, SANDBOX_TENANT));
  await db
    .delete(workflowTransitions)
    .where(eq(workflowTransitions.tenantId, SANDBOX_TENANT));
  await db
    .delete(workflowStates)
    .where(eq(workflowStates.tenantId, SANDBOX_TENANT));
  await db.delete(workflows).where(eq(workflows.tenantId, SANDBOX_TENANT));
  await db
    .delete(entityFields)
    .where(eq(entityFields.tenantId, SANDBOX_TENANT));
  await db
    .delete(automationRules)
    .where(eq(automationRules.tenantId, SANDBOX_TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, SANDBOX_TENANT));
  await db.delete(tenants).where(eq(tenants.id, SANDBOX_TENANT));
  await db.delete(tenants).where(eq(tenants.id, OTHER_TENANT));
});

describe("sandbox module data seeding", () => {
  it("gives every seeded record all five mandatory values, and the admin owns the workflows", async () => {
    const rows = await withTenantContext(SANDBOX_TENANT, (tx) =>
      tx
        .select({
          fields: entityInstances.fields,
          dueDate: entityInstances.dueDate,
          remark: entityInstances.remark,
          severity: entityInstances.severity,
          assignedTo: entityInstances.assignedTo,
        })
        .from(entityInstances)
        .where(eq(entityInstances.tenantId, SANDBOX_TENANT)),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(String((row.fields as Record<string, unknown>)["title"])).not.toBe(
        "",
      );
      expect(row.dueDate).not.toBeNull();
      expect(row.remark).toBeTruthy();
      expect(row.severity).toBeTruthy();
      expect(row.assignedTo).toBe(SEEDED_ADMIN);
    }

    const owners = await withTenantContext(SANDBOX_TENANT, (tx) =>
      tx
        .select({ createdBy: workflows.createdBy })
        .from(workflows)
        .where(eq(workflows.tenantId, SANDBOX_TENANT)),
    );
    expect(owners.length).toBeGreaterThan(0);
    for (const o of owners) expect(o.createdBy).toBe(SEEDED_ADMIN);
  });

  it("installs at least one core module and seeds real entity_instances rows for it", async () => {
    expect(installedSlugs.length).toBeGreaterThan(0);

    const rows = await withTenantContext(SANDBOX_TENANT, (tx) =>
      tx
        .select({ id: entityInstances.id })
        .from(entityInstances)
        .where(eq(entityInstances.tenantId, SANDBOX_TENANT)),
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it("seeded records are invisible under a different tenant's context -- is_sandbox gets no RLS exemption", async () => {
    const rows = await withTenantContext(OTHER_TENANT, (tx) =>
      tx
        .select({ id: entityInstances.id })
        .from(entityInstances)
        .where(eq(entityInstances.tenantId, SANDBOX_TENANT)),
    );
    expect(rows).toHaveLength(0);
  });

  it("at least one seeded record has a non-initial currentState, proving real transitions ran", async () => {
    const rows = await withTenantContext(SANDBOX_TENANT, (tx) =>
      tx
        .select({ currentState: entityInstances.currentState })
        .from(entityInstances)
        .where(eq(entityInstances.tenantId, SANDBOX_TENANT)),
    );
    const states = new Set(rows.map((r) => r.currentState));
    expect(states.size).toBeGreaterThan(1);
  });

  it("records the baseline module version of exactly the installed modules, and none for another tenant (#1253)", async () => {
    expect(installedSlugs.length).toBeGreaterThan(0);

    const rows = await withTenantContext(SANDBOX_TENANT, (tx) =>
      tx
        .select({
          moduleSlug: tenantModuleVersions.moduleSlug,
          appliedVersion: tenantModuleVersions.appliedVersion,
          appliedAt: tenantModuleVersions.appliedAt,
        })
        .from(tenantModuleVersions)
        .where(eq(tenantModuleVersions.tenantId, SANDBOX_TENANT)),
    );
    expect(rows.map((r) => r.moduleSlug).sort()).toEqual(
      [...installedSlugs].sort(),
    );
    for (const row of rows) {
      expect(row.appliedVersion).toBe("0.0.1");
      expect(row.appliedAt).toBeInstanceOf(Date);
    }

    const seenByOther = await withTenantContext(OTHER_TENANT, (tx) =>
      tx
        .select({ moduleSlug: tenantModuleVersions.moduleSlug })
        .from(tenantModuleVersions),
    );
    expect(seenByOther).toHaveLength(0);
  });
});
