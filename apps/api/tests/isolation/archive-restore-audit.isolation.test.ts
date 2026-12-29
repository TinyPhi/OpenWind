/**
 * Archiving and restoring a ticket is audited: one admin_audit_log row per ticket changed, children
 * included, in the same transaction. Checks the real action constraint and RLS, which a unit test
 * cannot. Registers the same hook apps/api/src/app.ts registers.
 *
 * Uses its own freshly generated tenants, so leftovers from other suites can't collide.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  tenantUsers,
  workflows,
  adminAuditLog,
} from "@platform/db";
import {
  createEntityType,
  createEntity,
  createChildRelation,
  archiveEntity,
  restoreEntity,
  registerEntityAuditHook,
} from "@platform/entity-engine";
import type { EntityType } from "@platform/entity-engine";
import { writeAuditEntry } from "@platform/audit";

const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();
const AGENT = "archive-audit-agent";

let ticketType: EntityType;
let workflowId: string;

const inFiveDays = (): string =>
  new Date(Date.now() + 5 * 86_400_000).toISOString();

async function newTicketWithChild(): Promise<{
  parentId: string;
  childId: string;
}> {
  return withTenantContext(TENANT, async (tx) => {
    const parent = await createEntity(tx, TENANT, {
      entityTypeId: ticketType.id,
      workflowId,
      fields: { title: "Parent" },
      dueDate: inFiveDays(),
      remark: "A ticket",
      severity: "medium",
      assignedTo: AGENT,
    });
    const { instance: child } = await createChildRelation(tx, TENANT, {
      parentId: parent.id,
      childFields: { title: "Child" },
      entityTypeId: ticketType.id,
      dueDate: inFiveDays(),
      remark: "A sub-task",
      severity: "medium",
      assignedTo: AGENT,
    });
    return { parentId: parent.id, childId: child.id };
  });
}

async function entries(
  instanceIds: string[],
  action: string,
  tenantId = TENANT,
): Promise<Array<{ resourceId: string; actorId: string }>> {
  return withTenantContext(tenantId, (tx) =>
    tx
      .select({
        resourceId: adminAuditLog.resourceId,
        actorId: adminAuditLog.actorId,
      })
      .from(adminAuditLog)
      .where(
        and(
          inArray(adminAuditLog.resourceId, instanceIds),
          eq(adminAuditLog.action, action),
        ),
      ),
  );
}

beforeAll(async () => {
  registerEntityAuditHook(async (p) => {
    await writeAuditEntry(p.db, {
      tenantId: p.tenantId,
      actorId: p.actorId,
      actorType: p.actorType,
      actingPersonId: p.actingPersonId,
      resourceType: p.resourceType,
      resourceId: p.resourceId,
      action: p.action,
      beforeSnapshot: p.beforeSnapshot,
      afterSnapshot: p.afterSnapshot,
      entityFields: p.entityFields,
    });
  });

  for (const id of [TENANT, OTHER_TENANT]) {
    await db.insert(tenants).values({
      id,
      name: `archive-audit ${id}`,
      slug: `archive-audit-${id}`,
    });
  }
  await db
    .insert(tenantUsers)
    .values({ tenantId: TENANT, userId: AGENT })
    .onConflictDoNothing();

  await withTenantContext(TENANT, async (tx) => {
    ticketType = await createEntityType(tx, TENANT, {
      name: `arch_audit_${Date.now()}`,
      plural: "arch_audits",
      allowCustomFields: true,
    });
    const [wf] = await tx
      .insert(workflows)
      .values({
        tenantId: TENANT,
        entityTypeId: ticketType.id,
        name: "Archive audit",
        initialState: "open",
      })
      .returning({ id: workflows.id });
    workflowId = wf!.id;
  });
});

afterAll(async () => {
  for (const table of [
    "admin_audit_log",
    "workflow_events",
    "outbox_events",
    "entity_relations",
    "entity_instances",
    "workflows",
    "entity_fields",
    "entity_types",
    "tenant_users",
  ]) {
    for (const id of [TENANT, OTHER_TENANT]) {
      await db.execute(
        sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${id}`,
      );
    }
  }
  for (const id of [TENANT, OTHER_TENANT]) {
    await db.execute(sql`DELETE FROM tenants WHERE id = ${id}`);
  }
});

describe("archiving and restoring a ticket is audited", () => {
  it("writes one entry per ticket, for the archive and for the restore", async () => {
    const { parentId, childId } = await newTicketWithChild();
    const ids = [parentId, childId];

    await withTenantContext(TENANT, (tx) =>
      archiveEntity(tx, TENANT, parentId, true, AGENT),
    );
    const archived = await entries(ids, "deleted");
    expect(archived.map((e) => e.resourceId).sort()).toEqual([...ids].sort());
    expect(archived.every((e) => e.actorId === AGENT)).toBe(true);

    await withTenantContext(TENANT, (tx) =>
      restoreEntity(tx, TENANT, parentId, AGENT),
    );
    const restored = await entries(ids, "restored");
    expect(restored.map((e) => e.resourceId).sort()).toEqual([...ids].sort());
    expect(restored.every((e) => e.actorId === AGENT)).toBe(true);
  });

  it("does not show another tenant the entries", async () => {
    const { parentId, childId } = await newTicketWithChild();
    await withTenantContext(TENANT, (tx) =>
      archiveEntity(tx, TENANT, parentId, true, AGENT),
    );

    expect(await entries([parentId, childId], "deleted", OTHER_TENANT)).toEqual(
      [],
    );
  });
});
