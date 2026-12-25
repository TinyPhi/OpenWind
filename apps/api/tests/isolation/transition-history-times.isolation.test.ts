/**
 * "When was it submitted, and by whom" comes from the transition history, not from a field
 * (#1515 option A, #1455). The history row is written by the server inside the transition, so a
 * client can neither set the time nor name another actor, whatever it puts in the request.
 *
 * Real Postgres, through withTenantContext so RLS is active as app_user.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  withTenantContext,
  withEventLogMaintenanceContext,
  entityInstances,
  entityTypes,
  workflows,
  workflowStates,
  workflowTransitions,
  workflowEvents,
} from "@platform/db";
import {
  executeTransition,
  getWorkflowEventLog,
} from "@platform/workflow-engine";

const TENANT = "ffffffff-1515-4000-a000-000000000001";
const OTHER_TENANT = "ffffffff-1515-4000-b000-000000000002";

const SUBMITTER = "u-1515-submitter";
const IMPERSONATED = "u-1515-someone-else";

let entityTypeId: string;
let workflowId: string;
let submitId: string;

async function newInstance(): Promise<string> {
  const [row] = await db
    .insert(entityInstances)
    .values({
      tenantId: TENANT,
      entityTypeId,
      workflowId,
      currentState: "draft",
      fields: {},
      createdBy: SUBMITTER,
    })
    .returning({ id: entityInstances.id });
  if (!row) throw new Error("instance insert failed");
  return row.id;
}

async function cleanTenantData(tenantId: string): Promise<void> {
  try {
    await withEventLogMaintenanceContext(tenantId, (tx) =>
      tx.delete(workflowEvents).where(eq(workflowEvents.tenantId, tenantId)),
    );
  } catch {
    await db
      .delete(workflowEvents)
      .where(eq(workflowEvents.tenantId, tenantId));
  }
  await db
    .delete(entityInstances)
    .where(eq(entityInstances.tenantId, tenantId));
  await db
    .delete(workflowTransitions)
    .where(eq(workflowTransitions.tenantId, tenantId));
  await db.delete(workflowStates).where(eq(workflowStates.tenantId, tenantId));
  await db.delete(workflows).where(eq(workflows.tenantId, tenantId));
}

beforeAll(async () => {
  for (const tenantId of [TENANT, OTHER_TENANT]) {
    await cleanTenantData(tenantId);
  }
  const ts = Date.now();
  const [et] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `isolation_history_${ts}`,
      plural: `isolation_histories_${ts}`,
      allowCustomFields: true,
    })
    .returning({ id: entityTypes.id });
  if (!et) throw new Error("entity type insert failed");
  entityTypeId = et.id;

  const [wf] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT,
      entityTypeId,
      name: "History workflow",
      initialState: "draft",
    })
    .returning({ id: workflows.id });
  if (!wf) throw new Error("workflow insert failed");
  workflowId = wf.id;

  await db.insert(workflowStates).values(
    ["draft", "submitted"].map((name, i) => ({
      tenantId: TENANT,
      workflowId: wf.id,
      name,
      label: name,
      isTerminal: name === "submitted",
      sortOrder: i,
    })),
  );
  const [t] = await db
    .insert(workflowTransitions)
    .values({
      tenantId: TENANT,
      workflowId: wf.id,
      fromState: "draft",
      toState: "submitted",
      label: "submit",
      allowedRoles: [],
      requiresComment: false,
      requiresFields: [],
    })
    .returning({ id: workflowTransitions.id });
  if (!t) throw new Error("transition insert failed");
  submitId = t.id;
});

afterAll(async () => {
  for (const tenantId of [TENANT, OTHER_TENANT]) {
    await cleanTenantData(tenantId);
  }
  if (entityTypeId) {
    await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
  }
});

describe("the transition history records who submitted and when", () => {
  it("records the acting user and the server's time for the move into the final state", async () => {
    const id = await newInstance();
    const before = Date.now();

    await withTenantContext(TENANT, (tx) =>
      executeTransition(tx, TENANT, {
        instanceId: id,
        transitionId: submitId,
        actorId: SUBMITTER,
        actorRoles: ["agent"],
      }),
    );

    const log = await withTenantContext(TENANT, (tx) =>
      getWorkflowEventLog(tx, TENANT, id),
    );
    const submitted = log.find((e) => e.toState === "submitted");
    expect(submitted?.actorId).toBe(SUBMITTER);
    expect(submitted?.fromState).toBe("draft");
    const at = submitted?.createdAt.getTime() ?? 0;
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("ignores a time or actor a client puts in the request metadata", async () => {
    const id = await newInstance();

    await withTenantContext(TENANT, (tx) =>
      executeTransition(tx, TENANT, {
        instanceId: id,
        transitionId: submitId,
        actorId: SUBMITTER,
        actorRoles: ["agent"],
        metadata: {
          submitted_at: "2001-01-01T00:00:00.000Z",
          actorId: IMPERSONATED,
          createdAt: "2001-01-01T00:00:00.000Z",
        },
      }),
    );

    const log = await withTenantContext(TENANT, (tx) =>
      getWorkflowEventLog(tx, TENANT, id),
    );
    const submitted = log.find((e) => e.toState === "submitted");
    expect(submitted?.actorId).toBe(SUBMITTER);
    expect(submitted?.createdAt.getFullYear()).toBeGreaterThanOrEqual(2026);
  });

  it("does not show another tenant's history", async () => {
    const id = await newInstance();
    await withTenantContext(TENANT, (tx) =>
      executeTransition(tx, TENANT, {
        instanceId: id,
        transitionId: submitId,
        actorId: SUBMITTER,
        actorRoles: ["agent"],
      }),
    );

    const log = await withTenantContext(OTHER_TENANT, (tx) =>
      getWorkflowEventLog(tx, OTHER_TENANT, id),
    );

    expect(log).toEqual([]);
  });
});
