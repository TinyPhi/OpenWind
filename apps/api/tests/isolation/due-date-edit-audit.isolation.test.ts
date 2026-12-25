/**
 * docs/specs/due-date.md R9 (#1507 item 3): an edit to a record's due date is audited with who
 * changed it, the old and the new date, and when, in the same transaction as the edit.
 *
 * Covers every path that writes a due date: a single update that carries fields, a single update
 * that carries only the due date (the path that wrote no audit entry at all), and both bulk
 * shapes. Registers the same hook apps/api/src/app.ts registers.
 *
 * Uses its own freshly generated tenant, so leftovers from other suites can't collide.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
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
  updateEntity,
  bulkUpdateEntities,
  registerEntityAuditHook,
} from "@platform/entity-engine";
import type { EntityType } from "@platform/entity-engine";
import { writeAuditEntry } from "@platform/audit";

const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();
const EDITOR = "due-date-audit-editor";

let ticketType: EntityType;
let workflowId: string;

const DAY = 86_400_000;
const inDays = (n: number): Date => new Date(Date.now() + n * DAY);

async function newTicket(due: Date): Promise<string> {
  const row = await withTenantContext(TENANT, (tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: ticketType.id,
      workflowId,
      fields: { title: "Ticket" },
      dueDate: due.toISOString(),
      remark: "A ticket",
      severity: "medium",
      assignedTo: EDITOR,
    }),
  );
  return row.id;
}

interface AuditRow {
  actorId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: Date;
}

async function updatedEntries(
  instanceId: string,
  tenantId = TENANT,
): Promise<AuditRow[]> {
  const rows = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        actorId: adminAuditLog.actorId,
        before: adminAuditLog.beforeSnapshot,
        after: adminAuditLog.afterSnapshot,
        createdAt: adminAuditLog.createdAt,
      })
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.resourceId, instanceId),
          eq(adminAuditLog.action, "updated"),
        ),
      )
      .orderBy(adminAuditLog.createdAt),
  );
  return rows as AuditRow[];
}

const sameInstant = (value: unknown, expected: Date): boolean =>
  typeof value === "string" && new Date(value).getTime() === expected.getTime();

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
      name: `due-date-audit ${id}`,
      slug: `due-date-audit-${id}`,
    });
  }
  await db
    .insert(tenantUsers)
    .values({ tenantId: TENANT, userId: EDITOR })
    .onConflictDoNothing();

  await withTenantContext(TENANT, async (tx) => {
    ticketType = await createEntityType(tx, TENANT, {
      name: `dd_audit_${Date.now()}`,
      plural: "dd_audits",
      allowCustomFields: true,
    });
    const [wf] = await tx
      .insert(workflows)
      .values({
        tenantId: TENANT,
        entityTypeId: ticketType.id,
        name: "Due-date audit",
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

describe("a due date edit is audited (#1507)", () => {
  it("records who, the old date and the new date for an edit that carries only the due date", async () => {
    const oldDue = inDays(5);
    const newDue = inDays(9);
    const id = await newTicket(oldDue);

    await withTenantContext(TENANT, (tx) =>
      updateEntity(tx, TENANT, id, {
        dueDate: newDue.toISOString(),
        actorId: EDITOR,
      }),
    );

    const entries = await updatedEntries(id);
    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry?.actorId).toBe(EDITOR);
    expect(sameInstant(entry?.before?.["dueDate"], oldDue)).toBe(true);
    expect(sameInstant(entry?.after?.["dueDate"], newDue)).toBe(true);
    expect(Date.now() - (entry?.createdAt.getTime() ?? 0)).toBeLessThan(60_000);
  });

  it("records the due date beside the field changes when one edit carries both", async () => {
    const oldDue = inDays(5);
    const newDue = inDays(12);
    const id = await newTicket(oldDue);

    await withTenantContext(TENANT, (tx) =>
      updateEntity(tx, TENANT, id, {
        fields: { title: "Renamed" },
        dueDate: newDue.toISOString(),
        actorId: EDITOR,
      }),
    );

    const [entry] = await updatedEntries(id);
    expect(entry?.before?.["title"]).toBe("Ticket");
    expect(entry?.after?.["title"]).toBe("Renamed");
    expect(sameInstant(entry?.before?.["dueDate"], oldDue)).toBe(true);
    expect(sameInstant(entry?.after?.["dueDate"], newDue)).toBe(true);
  });

  it("adds no due date to the entry of an edit that leaves it alone", async () => {
    const id = await newTicket(inDays(5));

    await withTenantContext(TENANT, (tx) =>
      updateEntity(tx, TENANT, id, {
        fields: { title: "Only the title" },
        actorId: EDITOR,
      }),
    );

    const [entry] = await updatedEntries(id);
    expect(entry?.after?.["title"]).toBe("Only the title");
    expect(entry?.before).not.toHaveProperty("dueDate");
    expect(entry?.after).not.toHaveProperty("dueDate");
  });

  it("adds no entry for a due-date write that sets the same date", async () => {
    const due = inDays(5);
    const id = await newTicket(due);

    await withTenantContext(TENANT, (tx) =>
      updateEntity(tx, TENANT, id, {
        dueDate: due.toISOString(),
        actorId: EDITOR,
      }),
    );

    expect(await updatedEntries(id)).toHaveLength(0);
  });

  it("records a bulk edit of only the due date", async () => {
    const oldDue = inDays(5);
    const newDue = inDays(8);
    const id = await newTicket(oldDue);

    await withTenantContext(TENANT, (tx) =>
      bulkUpdateEntities(tx, TENANT, [
        { id, input: { dueDate: newDue.toISOString(), actorId: EDITOR } },
      ]),
    );

    const [entry] = await updatedEntries(id);
    expect(entry?.actorId).toBe(EDITOR);
    expect(sameInstant(entry?.before?.["dueDate"], oldDue)).toBe(true);
    expect(sameInstant(entry?.after?.["dueDate"], newDue)).toBe(true);
  });

  it("records a bulk edit that carries fields and a due date", async () => {
    const oldDue = inDays(5);
    const newDue = inDays(10);
    const id = await newTicket(oldDue);

    await withTenantContext(TENANT, (tx) =>
      bulkUpdateEntities(tx, TENANT, [
        {
          id,
          input: {
            fields: { title: "Bulk renamed" },
            dueDate: newDue.toISOString(),
            actorId: EDITOR,
          },
        },
      ]),
    );

    const [entry] = await updatedEntries(id);
    expect(entry?.after?.["title"]).toBe("Bulk renamed");
    expect(sameInstant(entry?.before?.["dueDate"], oldDue)).toBe(true);
    expect(sameInstant(entry?.after?.["dueDate"], newDue)).toBe(true);
  });

  it("does not show another tenant the entry", async () => {
    const id = await newTicket(inDays(5));
    await withTenantContext(TENANT, (tx) =>
      updateEntity(tx, TENANT, id, {
        dueDate: inDays(6).toISOString(),
        actorId: EDITOR,
      }),
    );

    expect(await updatedEntries(id, OTHER_TENANT)).toEqual([]);
  });
});
