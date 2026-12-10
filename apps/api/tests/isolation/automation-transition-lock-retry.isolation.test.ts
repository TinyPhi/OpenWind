/**
 * #1347: an automation's transition action that meets a row lock held by a field edit used to be lost
 * (the executor records the run as failed and does not retry). It now retries a few times. Real
 * Postgres and Redis.
 *
 * A held edit is an `updateEntity` in a transaction that has not committed: its write holds the record's
 * row lock, so the transition's `FOR UPDATE NOWAIT` fails with TRANSITION_LOCKED until the edit commits.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import Redis from "ioredis";
import {
  db,
  tenants,
  withTenantContext,
  automationRules,
  automationExecutions,
  outboxEvents,
  workflowEvents,
  entityInstances,
  workflowTransitions,
  workflowStates,
  workflows,
  entityTypes,
  entityFields,
} from "@platform/db";
import { env } from "@platform/config";
import {
  createEntityType,
  createEntity,
  updateEntity,
} from "@platform/entity-engine";
import {
  createWorkflow,
  addWorkflowState,
  addWorkflowTransition,
} from "@platform/workflow-engine";
import {
  createAutomationRule,
  executeAutomationRules,
} from "@platform/automation-engine";

const TENANT = "cccccccc-1347-4000-c000-000000000001";
const caller = { userId: "test-actor", isGlobalAdmin: true };
const CIRCUIT_KEY = `circuit:${TENANT}:transition`;

let redis: Redis;
let triggerTypeId: string;
let ruleId: string;
let workflowId: string;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function newOrder(): Promise<string> {
  const instance = await withTenantContext(TENANT, (tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: orderTypeId,
      workflowId,
      fields: { title: "order" },
    }),
  );
  return instance.id;
}

let orderTypeId: string;
let doneTransitionId: string;

async function stateOf(id: string): Promise<string | undefined> {
  const [row] = await db
    .select({ currentState: entityInstances.currentState })
    .from(entityInstances)
    .where(eq(entityInstances.id, id));
  return row?.currentState;
}

async function lastStatus(): Promise<string | undefined> {
  const [row] = await db
    .select({ status: automationExecutions.status })
    .from(automationExecutions)
    .where(
      and(
        eq(automationExecutions.tenantId, TENANT),
        eq(automationExecutions.ruleId, ruleId),
      ),
    )
    .orderBy(automationExecutions.startedAt)
    .limit(100);
  return row?.status;
}

/** Holds an uncommitted field edit on `id` for `holdMs`, and runs the automation while it is held. */
async function runAutomationWhileEditHeld(
  id: string,
  holdMs: number,
): Promise<void> {
  let automation: Promise<unknown> | undefined;
  await withTenantContext(TENANT, async (editTx) => {
    await updateEntity(editTx, TENANT, id, { fields: { title: "edited" } });
    automation = withTenantContext(TENANT, (tx) =>
      executeAutomationRules(
        tx,
        TENANT,
        {
          version: 1,
          eventType: "entity.created",
          tenantId: TENANT,
          instanceId: randomUUID(),
          entityTypeId: triggerTypeId,
          fields: {},
          createdBy: null,
        },
        0,
        redis,
      ),
    );
    await sleep(holdMs);
  });
  await automation;
}

beforeAll(async () => {
  redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  await db
    .insert(tenants)
    .values({ id: TENANT, name: "#1347", slug: `lock-retry-${TENANT}` })
    .onConflictDoNothing();

  const trigger = await createEntityType(db, TENANT, {
    name: `lr_trigger_${Date.now()}`,
    plural: "lr_triggers",
    allowCustomFields: true,
  });
  triggerTypeId = trigger.id;
  const order = await createEntityType(db, TENANT, {
    name: `lr_order_${Date.now()}`,
    plural: "lr_orders",
    allowCustomFields: true,
  });
  orderTypeId = order.id;
  const wf = await createWorkflow(db, TENANT, "test-actor", {
    entityTypeId: order.id,
    name: `lr_wf_${Date.now()}`,
    initialState: "open",
  });
  workflowId = wf.id;
  await addWorkflowState(db, TENANT, wf.id, caller, {
    name: "open",
    label: "Open",
    isTerminal: false,
    sortOrder: 0,
  });
  await addWorkflowState(db, TENANT, wf.id, caller, {
    name: "done",
    label: "Done",
    isTerminal: true,
    sortOrder: 1,
  });
  doneTransitionId = (
    await addWorkflowTransition(db, TENANT, wf.id, caller, {
      fromState: "open",
      toState: "done",
    })
  ).id;
});

afterAll(async () => {
  await redis.del(CIRCUIT_KEY);
  await redis.quit();
  await db
    .delete(automationExecutions)
    .where(eq(automationExecutions.tenantId, TENANT));
  await db.delete(automationRules).where(eq(automationRules.tenantId, TENANT));
  await db.delete(outboxEvents).where(eq(outboxEvents.tenantId, TENANT));
  await db.delete(workflowEvents).where(eq(workflowEvents.tenantId, TENANT));
  await db.delete(entityInstances).where(eq(entityInstances.tenantId, TENANT));
  await db
    .delete(workflowTransitions)
    .where(eq(workflowTransitions.tenantId, TENANT));
  await db.delete(workflowStates).where(eq(workflowStates.tenantId, TENANT));
  await db.delete(workflows).where(eq(workflows.tenantId, TENANT));
  await db.delete(entityFields).where(eq(entityFields.tenantId, TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

async function ruleFor(instanceId: string): Promise<void> {
  if (ruleId !== undefined) {
    await db
      .delete(automationExecutions)
      .where(eq(automationExecutions.ruleId, ruleId));
    await db.delete(automationRules).where(eq(automationRules.id, ruleId));
  }
  ruleId = (
    await createAutomationRule(db, TENANT, {
      name: `move the order to done ${instanceId}`,
      triggerType: "entity.created",
      triggerConfig: { entityTypeId: triggerTypeId },
      actions: [
        {
          type: "transition",
          config: { instanceId, transitionId: doneTransitionId },
        },
      ],
    })
  ).id;
}

describe("automation transition meets a held field edit (#1347)", () => {
  it("completes once the edit commits, within the retries", async () => {
    const id = await newOrder();
    await ruleFor(id);
    await runAutomationWhileEditHeld(id, 300);
    expect(await stateOf(id)).toBe("done");
    expect(await lastStatus()).toBe("success");
  });

  it("gives up after the retries, records the run as failed, and does not count it towards the circuit breaker", async () => {
    await redis.del(CIRCUIT_KEY);
    const id = await newOrder();
    await ruleFor(id);
    // The retries span 0.2 + 0.4 + 0.8 s: hold the edit well past that.
    await runAutomationWhileEditHeld(id, 2500);
    expect(await stateOf(id)).toBe("open");
    expect(await lastStatus()).toBe("failed");
    expect(await redis.get(CIRCUIT_KEY)).toBeNull();
  });
});
