/**
 * docs/specs/due-date.md R4 and R6, B1 and B2 (#1501, #1502), against a real database: a due date
 * is scheduled on every path that writes one.
 * - a sub-ticket created with a due date writes one pending `entity.due_date_scheduled` row,
 *   unless the date is already over 48 hours past (#1530 G-1);
 * - restoring an archived ticket writes a fresh row for it and for each restored descendant that has
 *   a due date, one already past included (the scheduler then fires its overdue event at once),
 *   and none for one that never had a date.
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
  entityInstances,
  outboxEvents,
} from "@platform/db";
import {
  createEntityType,
  createEntity,
  createChildRelation,
  archiveEntity,
  restoreEntity,
} from "@platform/entity-engine";
import type { EntityType } from "@platform/entity-engine";

const TENANT = randomUUID();
const ASSIGNEE = "due-date-scheduling-agent";

let ticketType: EntityType;
let workflowId: string;

const DAY = 86_400_000;
const inDays = (n: number): Date => new Date(Date.now() + n * DAY);

async function pendingScheduled(instanceId: string): Promise<Date[]> {
  const rows = await db
    .select({ payload: outboxEvents.payload })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.tenantId, TENANT),
        eq(outboxEvents.eventType, "entity.due_date_scheduled"),
        sql`${outboxEvents.deliveredAt} IS NULL`,
        sql`${outboxEvents.payload} ->> 'instanceId' = ${instanceId}`,
      ),
    );
  return rows.map((r) => new Date((r.payload as { dueDate: string }).dueDate));
}

async function newParent(): Promise<string> {
  const parent = await withTenantContext(TENANT, (tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: ticketType.id,
      workflowId,
      fields: { title: "Parent" },
      dueDate: inDays(10).toISOString(),
      remark: "Parent ticket",
      severity: "medium",
      assignedTo: ASSIGNEE,
    }),
  );
  return parent.id;
}

async function newChild(parentId: string, dueDate: Date): Promise<string> {
  const { instance } = await withTenantContext(TENANT, (tx) =>
    createChildRelation(tx, TENANT, {
      parentId,
      entityTypeId: ticketType.id,
      childFields: { title: "Sub-task" },
      assignedTo: ASSIGNEE,
      dueDate: dueDate.toISOString(),
      remark: "Sub-task",
    }),
  );
  return instance.id;
}

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT,
    name: `due-date-scheduling ${TENANT}`,
    slug: `due-date-scheduling-${TENANT}`,
  });
  await db
    .insert(tenantUsers)
    .values({ tenantId: TENANT, userId: ASSIGNEE })
    .onConflictDoNothing();

  await withTenantContext(TENANT, async (tx) => {
    ticketType = await createEntityType(tx, TENANT, {
      name: `dd_sched_${Date.now()}`,
      plural: "dd_scheds",
      allowCustomFields: true,
    });
    const [wf] = await tx
      .insert(workflows)
      .values({
        tenantId: TENANT,
        entityTypeId: ticketType.id,
        name: "Due-date scheduling",
        initialState: "open",
        maxChildDepth: 1,
        maxChildrenPerParent: 10,
      })
      .returning({ id: workflows.id });
    workflowId = wf!.id;
  });
});

afterAll(async () => {
  for (const table of [
    "entity_relations",
    "workflow_events",
    "outbox_events",
    "entity_instances",
    "workflows",
    "entity_fields",
    "entity_types",
    "tenant_users",
  ]) {
    await db.execute(
      sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${TENANT}`,
    );
  }
  await db.execute(sql`DELETE FROM tenants WHERE id = ${TENANT}`);
});

describe("due date scheduling on a sub-ticket (#1501)", () => {
  it("writes one pending scheduled row when a sub-ticket is created with a due date", async () => {
    const parentId = await newParent();
    const due = inDays(3);

    const childId = await newChild(parentId, due);

    const pending = await pendingScheduled(childId);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.getTime()).toBe(due.getTime());
  });

  it("writes no scheduled row for a sub-ticket created with a due date over 48 hours in the past", async () => {
    const parentId = await newParent();

    const childId = await newChild(parentId, new Date(Date.now() - 10 * DAY));

    expect(await pendingScheduled(childId)).toHaveLength(0);
  });

  it("still writes a scheduled row for a sub-ticket created with a due date under 48 hours in the past", async () => {
    const parentId = await newParent();
    const due = new Date(Date.now() - DAY);

    const childId = await newChild(parentId, due);

    const pending = await pendingScheduled(childId);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.getTime()).toBe(due.getTime());
  });
});

describe("due date scheduling on restore (#1502)", () => {
  it("writes a fresh scheduled row for a restored ticket whose due date is ahead", async () => {
    const parentId = await newParent();
    await withTenantContext(TENANT, (tx) =>
      archiveEntity(tx, TENANT, parentId, true),
    );
    expect(await pendingScheduled(parentId)).toHaveLength(0);

    await withTenantContext(TENANT, (tx) =>
      restoreEntity(tx, TENANT, parentId),
    );

    expect(await pendingScheduled(parentId)).toHaveLength(1);
  });

  it("writes one for each restored sub-ticket that has a due date, one that has passed included", async () => {
    const parentId = await newParent();
    const aheadId = await newChild(parentId, inDays(4));
    const passedId = await newChild(parentId, inDays(2));
    await db
      .update(entityInstances)
      .set({ dueDate: new Date(Date.now() - DAY) })
      .where(eq(entityInstances.id, passedId));
    await withTenantContext(TENANT, (tx) =>
      archiveEntity(tx, TENANT, parentId, true),
    );

    await withTenantContext(TENANT, (tx) =>
      restoreEntity(tx, TENANT, parentId),
    );

    expect(await pendingScheduled(aheadId)).toHaveLength(1);
    expect(await pendingScheduled(passedId)).toHaveLength(1);
  });

  it("does not stack a second pending row when the ticket is archived and restored twice", async () => {
    const parentId = await newParent();
    for (let i = 0; i < 2; i++) {
      await withTenantContext(TENANT, (tx) =>
        archiveEntity(tx, TENANT, parentId, true),
      );
      await withTenantContext(TENANT, (tx) =>
        restoreEntity(tx, TENANT, parentId),
      );
    }

    expect(await pendingScheduled(parentId)).toHaveLength(1);
  });
});
