/**
 * #1694: a step cannot be deleted under an item that is on its way into it. The mover holds a
 * key-share lock on the step, so the delete waits and then counts the item; and a mover that
 * waits for a delete finds the step gone. Real Postgres, two concurrent transactions.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  entityInstances,
  entityTypes,
  outboxEvents,
  tenants,
  withTenantContext,
  workflowEvents,
  workflowStates,
  workflows,
} from "@platform/db";
import { lockStateForEntry, setEntityState } from "@platform/entity-engine";
import {
  assertStatesNotOccupied,
  lockStatesForDelete,
} from "@platform/workflow-engine";

const TENANT = "aaaaaaaa-1694-4000-a000-0000000000e1";
let typeId: string;
let workflowId: string;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function addState(name: string): Promise<string> {
  const [row] = await db
    .insert(workflowStates)
    .values({ tenantId: TENANT, workflowId, name, label: name })
    .returning({ id: workflowStates.id });
  return row!.id;
}

/** What both delete paths do: lock, count, delete. */
function deleteStep(stateId: string, name: string): Promise<void> {
  return withTenantContext(TENANT, async (tx) => {
    await lockStatesForDelete(tx, TENANT, workflowId, [stateId]);
    await assertStatesNotOccupied(tx, TENANT, workflowId, [name]);
    await tx.delete(workflowStates).where(eq(workflowStates.id, stateId));
  });
}

async function cleanup(): Promise<void> {
  await db.delete(outboxEvents).where(eq(outboxEvents.tenantId, TENANT));
  await db.delete(workflowEvents).where(eq(workflowEvents.tenantId, TENANT));
  await db.delete(entityInstances).where(eq(entityInstances.tenantId, TENANT));
  await db.delete(workflowStates).where(eq(workflowStates.tenantId, TENANT));
  await db.delete(workflows).where(eq(workflows.tenantId, TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
}

beforeAll(async () => {
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1694", slug: `race-1694-${TENANT}` })
    .onConflictDoNothing();
  const [type] = await db
    .insert(entityTypes)
    .values({ tenantId: TENANT, name: "thing_1694", plural: "things_1694" })
    .returning({ id: entityTypes.id });
  typeId = type!.id;
  const [workflow] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT,
      entityTypeId: typeId,
      name: "wf 1694",
      initialState: "start",
    })
    .returning({ id: workflows.id });
  workflowId = workflow!.id;
});

afterAll(cleanup);

describe("deleting a step against a concurrent move into it (#1694)", () => {
  it("makes the delete wait for the move, then refuses it and names the step", async () => {
    const stateId = await addState("review");
    let deletion: Promise<unknown> = Promise.resolve();

    await withTenantContext(TENANT, async (tx) => {
      expect(await lockStateForEntry(tx, TENANT, workflowId, "review")).toBe(
        true,
      );
      deletion = deleteStep(stateId, "review").catch((err: unknown) => err);
      await sleep(300);
      await tx.insert(entityInstances).values({
        tenantId: TENANT,
        entityTypeId: typeId,
        workflowId,
        currentState: "review",
        fields: { title: "in flight" },
      });
    });

    await expect(deletion).resolves.toMatchObject({
      code: "WORKFLOW_STATE_IN_USE",
      meta: { occupied: [{ name: "review", count: 1 }] },
    });
  });

  it("makes a move wait for the delete, then finds the step gone", async () => {
    const stateId = await addState("obsolete");
    let found: Promise<boolean> = Promise.resolve(true);

    await withTenantContext(TENANT, async (tx) => {
      await lockStatesForDelete(tx, TENANT, workflowId, [stateId]);
      found = withTenantContext(TENANT, (other) =>
        lockStateForEntry(other, TENANT, workflowId, "obsolete"),
      );
      await sleep(300);
      await tx.delete(workflowStates).where(eq(workflowStates.id, stateId));
    });

    await expect(found).resolves.toBe(false);
  });

  it("holds the delete back during a direct state set", async () => {
    await addState("start");
    const stateId = await addState("parked");
    const [item] = await db
      .insert(entityInstances)
      .values({
        tenantId: TENANT,
        entityTypeId: typeId,
        workflowId,
        currentState: "start",
        fields: {},
      })
      .returning({ id: entityInstances.id });
    let deletion: Promise<unknown> = Promise.resolve();

    await withTenantContext(TENANT, async (tx) => {
      await setEntityState(tx, TENANT, item!.id, "parked");
      deletion = deleteStep(stateId, "parked").catch((err: unknown) => err);
      await sleep(300);
    });

    await expect(deletion).resolves.toMatchObject({
      code: "WORKFLOW_STATE_IN_USE",
      meta: { occupied: [{ name: "parked", count: 1 }] },
    });
  });

  it("finds no step for another tenant", async () => {
    await addState("private");
    await withTenantContext(TENANT, async (tx) => {
      await expect(
        lockStateForEntry(
          tx,
          "aaaaaaaa-1694-4000-a000-0000000000e2",
          workflowId,
          "private",
        ),
      ).resolves.toBe(false);
    });
  });

  it("does not hold back an ordinary edit of the step", async () => {
    const stateId = await addState("edited");

    await withTenantContext(TENANT, async (tx) => {
      await lockStateForEntry(tx, TENANT, workflowId, "edited");
      await withTenantContext(TENANT, (other) =>
        other
          .update(workflowStates)
          .set({ label: "Edited" })
          .where(eq(workflowStates.id, stateId)),
      );
    });
  });
});
