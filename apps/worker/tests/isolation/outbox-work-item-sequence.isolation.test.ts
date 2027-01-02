/**
 * ES4 (#1604, docs/specs/event-subscriptions.md R5, V3): a published outbox event is numbered inside
 * the transaction that writes it, in the order the changes commit. Real Postgres, real engines.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  db,
  tenants,
  entityTypes,
  entityInstances,
  workflows,
  workflowEvents,
  workflowStates,
  outboxEvents,
  workItemEventSequences,
  withTenantContext,
  type DbOrTx,
} from "@platform/db";
import {
  bulkSetState,
  createEntity,
  updateEntity,
} from "@platform/entity-engine";

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const ACTOR = "seq-actor";

interface Fixture {
  tenantId: string;
  entityTypeId: string;
  workflowId: string;
}
let a: Fixture;
let b: Fixture;

async function makeTenant(name: string): Promise<Fixture> {
  const [t] = await db
    .insert(tenants)
    .values({ name: `Seq ${name}`, slug: `seq-${name}-${SUFFIX}` })
    .returning({ id: tenants.id });
  const tenantId = t!.id;
  return withTenantContext(tenantId, async (tx) => {
    const [et] = await tx
      .insert(entityTypes)
      .values({ tenantId, name: `seq_${SUFFIX}`, plural: `seqs_${SUFFIX}` })
      .returning({ id: entityTypes.id });
    const [wf] = await tx
      .insert(workflows)
      .values({
        tenantId,
        entityTypeId: et!.id,
        name: "Default",
        initialState: "open",
      })
      .returning({ id: workflows.id });
    await tx.insert(workflowStates).values(
      ["open", "done"].map((state) => ({
        tenantId,
        workflowId: wf!.id,
        name: state,
        label: state,
      })),
    );
    return { tenantId, entityTypeId: et!.id, workflowId: wf!.id };
  });
}

/** A work item that has no events yet. */
async function makeItem(f: Fixture): Promise<string> {
  return withTenantContext(f.tenantId, async (tx) => {
    const [row] = await tx
      .insert(entityInstances)
      .values({ ...f, currentState: "open", createdBy: ACTOR })
      .returning({ id: entityInstances.id });
    return row!.id;
  });
}

async function emit(
  tx: DbOrTx,
  tenantId: string,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<{ id: string; sequence: number | null; createdAt: Date }> {
  const [row] = await tx
    .insert(outboxEvents)
    .values({ tenantId, eventType, payload })
    .returning({
      id: outboxEvents.id,
      sequence: outboxEvents.workItemSequence,
      createdAt: outboxEvents.createdAt,
    });
  return row!;
}

async function eventsOf(
  f: Fixture,
  itemId: string,
): Promise<Array<{ type: string; sequence: number | null }>> {
  return withTenantContext(f.tenantId, (tx) =>
    tx
      .select({
        type: outboxEvents.eventType,
        sequence: outboxEvents.workItemSequence,
      })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.tenantId, f.tenantId),
          sql`${outboxEvents.payload} ->> 'instanceId' = ${itemId}`,
        ),
      )
      .orderBy(outboxEvents.workItemSequence),
  );
}

describe("outbox work-item sequence (ES4, R5)", () => {
  beforeAll(async () => {
    a = await makeTenant("a");
    b = await makeTenant("b");
  });

  afterAll(async () => {
    for (const f of [a, b]) {
      await db
        .delete(outboxEvents)
        .where(eq(outboxEvents.tenantId, f.tenantId));
      await db
        .delete(workItemEventSequences)
        .where(eq(workItemEventSequences.tenantId, f.tenantId));
      await db
        .delete(workflowEvents)
        .where(eq(workflowEvents.tenantId, f.tenantId));
      await db
        .delete(entityInstances)
        .where(eq(entityInstances.tenantId, f.tenantId));
      await db
        .delete(workflowStates)
        .where(eq(workflowStates.tenantId, f.tenantId));
      await db.delete(workflows).where(eq(workflows.tenantId, f.tenantId));
      await db.delete(entityTypes).where(eq(entityTypes.tenantId, f.tenantId));
      await db.delete(tenants).where(eq(tenants.id, f.tenantId));
    }
  });

  it("numbers created before assigned when one create writes both", async () => {
    const item = await withTenantContext(a.tenantId, (tx) =>
      createEntity(tx, a.tenantId, {
        entityTypeId: a.entityTypeId,
        workflowId: a.workflowId,
        fields: {},
        createdBy: ACTOR,
        assignedTo: "user-1",
      }),
    );
    expect(await eventsOf(a, item.id)).toEqual([
      { type: "entity.created", sequence: 1 },
      { type: "entity.assigned", sequence: 2 },
    ]);
  });

  it("numbers a reassignment and a state change after what came before", async () => {
    const id = await makeItem(a);
    for (const assignedTo of ["user-1", "user-2"]) {
      await withTenantContext(a.tenantId, (tx) =>
        updateEntity(tx, a.tenantId, id, { assignedTo, actorId: ACTOR }),
      );
    }
    const moved = await withTenantContext(a.tenantId, (tx) =>
      bulkSetState(tx, a.tenantId, [{ id, state: "done" }], ACTOR),
    );
    expect(moved.errors).toEqual([]);
    const events = (await eventsOf(a, id)).filter((e) => e.sequence !== null);
    expect(events).toEqual([
      { type: "entity.assigned", sequence: 1 },
      { type: "entity.assigned", sequence: 2 },
      { type: "entity.unassigned", sequence: 3 },
      { type: "workflow.transitioned", sequence: 4 },
    ]);
  });

  it("follows commit order, not start order, when two transactions overlap", async () => {
    const id = await makeItem(a);
    const payload = { instanceId: id };

    const { first, second } = await withTenantContext(
      a.tenantId,
      async (early) => {
        // now() is fixed by this transaction's first statement, so it starts before the other one.
        await early.execute(sql`SELECT now()`);
        await new Promise((r) => setTimeout(r, 20));
        const committedFirst = await withTenantContext(a.tenantId, (late) =>
          emit(late, a.tenantId, "workflow.transitioned", payload),
        );
        const committedSecond = await emit(
          early,
          a.tenantId,
          "workflow.transitioned",
          payload,
        );
        return { first: committedFirst, second: committedSecond };
      },
    );

    // The case that sorting by created_at gets wrong.
    expect(second.createdAt.getTime()).toBeLessThan(first.createdAt.getTime());
    expect(first.sequence).toBe(1);
    expect(second.sequence).toBe(2);
  });

  it("makes a second writer wait until the first has committed", async () => {
    const id = await makeItem(a);
    const payload = { instanceId: id };
    const order: string[] = [];
    let waiting: Promise<{ sequence: number | null }> | undefined;

    const first = await withTenantContext(a.tenantId, async (tx) => {
      const row = await emit(tx, a.tenantId, "entity.assigned", payload);
      waiting = withTenantContext(a.tenantId, async (other) => {
        const r = await emit(other, a.tenantId, "entity.assigned", payload);
        order.push("second numbered");
        return r;
      });
      await new Promise((r) => setTimeout(r, 200));
      order.push("first about to commit");
      return row;
    });

    const second = await waiting!;
    expect(order).toEqual(["first about to commit", "second numbered"]);
    expect([first.sequence, second.sequence]).toEqual([1, 2]);
  });

  it("uses no number for a change that rolls back", async () => {
    const id = await makeItem(a);
    await expect(
      withTenantContext(a.tenantId, async (tx) => {
        await emit(tx, a.tenantId, "entity.assigned", { instanceId: id });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    const next = await withTenantContext(a.tenantId, (tx) =>
      emit(tx, a.tenantId, "entity.assigned", { instanceId: id }),
    );
    expect(next.sequence).toBe(1);
  });

  it("numbers only published event types, and never fails on a payload without a usable id", async () => {
    const id = await makeItem(a);
    const rows = await withTenantContext(a.tenantId, async (tx) => [
      await emit(tx, a.tenantId, "entity.updated", { instanceId: id }),
      await emit(tx, a.tenantId, "entity.created", {}),
      await emit(tx, a.tenantId, "entity.created", { instanceId: "not-a-id" }),
      await emit(tx, a.tenantId, "workflow.sla_breached", { instanceId: id }),
    ]);
    expect(rows.map((r) => r.sequence)).toEqual([null, null, null, 1]);
  });

  it("keeps each tenant's counter separate, even for the same work item id", async () => {
    const id = randomUUID();
    const payload = { instanceId: id };
    for (let i = 0; i < 2; i++) {
      await withTenantContext(a.tenantId, (tx) =>
        emit(tx, a.tenantId, "entity.assigned", payload),
      );
    }
    const inB = await withTenantContext(b.tenantId, (tx) =>
      emit(tx, b.tenantId, "entity.assigned", payload),
    );
    expect(inB.sequence).toBe(1);

    // Tenant B can neither see tenant A's counter nor advance it by naming tenant A.
    const seen = await withTenantContext(b.tenantId, (tx) =>
      tx
        .select({ tenantId: workItemEventSequences.tenantId })
        .from(workItemEventSequences)
        .where(
          and(
            eq(workItemEventSequences.workItemId, id),
            inArray(workItemEventSequences.tenantId, [a.tenantId, b.tenantId]),
          ),
        ),
    );
    expect(seen).toEqual([{ tenantId: b.tenantId }]);
    await expect(
      withTenantContext(b.tenantId, (tx) =>
        emit(tx, a.tenantId, "entity.assigned", payload),
      ),
    ).rejects.toThrow();
    const nextInA = await withTenantContext(a.tenantId, (tx) =>
      emit(tx, a.tenantId, "entity.assigned", payload),
    );
    expect(nextInA.sequence).toBe(3);
  });
});
