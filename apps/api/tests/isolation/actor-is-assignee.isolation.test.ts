/**
 * actor_is_assignee transition condition (#1516, docs/specs/segregation-of-duties.md).
 *
 * Real Postgres, and every engine call goes through withTenantContext, so RLS is active as
 * app_user. The workflow is draft -> doing -> done:
 *   start        draft -> doing  actor_is_assignee
 *   admin_start  draft -> doing  role admin, no condition (how an admin gets past the rule)
 *   finish       doing -> done   no rule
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
  getAvailableTransitions,
  WorkflowError,
} from "@platform/workflow-engine";

const TENANT = "ffffffff-1516-4000-a000-000000000001";
const OTHER_TENANT = "ffffffff-1516-4000-b000-000000000002";

const CREATOR = "u-1516-creator";
const ASSIGNEE = "u-1516-assignee";
const NEW_ASSIGNEE = "u-1516-new-assignee";
const BYSTANDER = "u-1516-bystander";

let entityTypeId: string;
let workflowId: string;
let startId: string;
let adminStartId: string;

async function newInstance(assignedTo: string | null): Promise<string> {
  const [row] = await db
    .insert(entityInstances)
    .values({
      tenantId: TENANT,
      entityTypeId,
      workflowId,
      currentState: "draft",
      fields: {},
      createdBy: CREATOR,
      assignedTo,
    })
    .returning({ id: entityInstances.id });
  if (!row) throw new Error("instance insert failed");
  return row.id;
}

function act(
  instanceId: string,
  transitionId: string,
  actorId: string | undefined,
  actorRoles: string[] = ["agent"],
  tenantId = TENANT,
) {
  return withTenantContext(tenantId, (tx) =>
    executeTransition(tx, tenantId, {
      instanceId,
      transitionId,
      ...(actorId !== undefined && { actorId }),
      actorRoles,
    }),
  );
}

async function errorCode(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    return err instanceof WorkflowError ? err.code : "NOT_A_WORKFLOW_ERROR";
  }
}

function labelsFor(
  instanceId: string,
  actorId: string | undefined,
  roles: string[],
): Promise<string[]> {
  return withTenantContext(TENANT, (tx) =>
    getAvailableTransitions(tx, TENANT, instanceId, roles, actorId),
  ).then((list) => list.map((t) => t.label).sort());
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
      name: `isolation_assignee_${ts}`,
      plural: `isolation_assignees_${ts}`,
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
      name: "Assignee workflow",
      initialState: "draft",
    })
    .returning({ id: workflows.id });
  if (!wf) throw new Error("workflow insert failed");
  workflowId = wf.id;

  await db.insert(workflowStates).values(
    ["draft", "doing", "done"].map((name, i) => ({
      tenantId: TENANT,
      workflowId: wf.id,
      name,
      label: name,
      isTerminal: name === "done",
      sortOrder: i,
    })),
  );

  const rows = await db
    .insert(workflowTransitions)
    .values([
      {
        tenantId: TENANT,
        workflowId: wf.id,
        fromState: "draft",
        toState: "doing",
        label: "start",
        allowedRoles: [],
        conditions: { op: "actor_is_assignee" },
        requiresComment: false,
        requiresFields: [],
      },
      {
        tenantId: TENANT,
        workflowId: wf.id,
        fromState: "draft",
        toState: "doing",
        label: "admin_start",
        allowedRoles: ["admin"],
        requiresComment: false,
        requiresFields: [],
      },
      {
        tenantId: TENANT,
        workflowId: wf.id,
        fromState: "doing",
        toState: "done",
        label: "finish",
        allowedRoles: [],
        requiresComment: false,
        requiresFields: [],
      },
    ])
    .returning({
      id: workflowTransitions.id,
      label: workflowTransitions.label,
    });
  startId = rows.find((r) => r.label === "start")?.id ?? "";
  adminStartId = rows.find((r) => r.label === "admin_start")?.id ?? "";
});

afterAll(async () => {
  for (const tenantId of [TENANT, OTHER_TENANT]) {
    await cleanTenantData(tenantId);
  }
  if (entityTypeId) {
    await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
  }
});

describe("actor_is_assignee", () => {
  it("lets the assignee take the transition", async () => {
    const id = await newInstance(ASSIGNEE);

    const event = await act(id, startId, ASSIGNEE);

    expect(event.toState).toBe("doing");
  });

  it("refuses someone who is not the assignee, the creator included", async () => {
    const id = await newInstance(ASSIGNEE);

    expect(await errorCode(act(id, startId, BYSTANDER))).toBe(
      "CONDITION_NOT_MET",
    );
    expect(await errorCode(act(id, startId, CREATOR))).toBe(
      "CONDITION_NOT_MET",
    );
  });

  it("refuses everyone on an unassigned record", async () => {
    const id = await newInstance(null);

    expect(await errorCode(act(id, startId, ASSIGNEE))).toBe(
      "CONDITION_NOT_MET",
    );
    expect(await errorCode(act(id, startId, CREATOR))).toBe(
      "CONDITION_NOT_MET",
    );
  });

  it("refuses an unidentified actor", async () => {
    const id = await newInstance(ASSIGNEE);

    expect(await errorCode(act(id, startId, undefined))).toBe(
      "CONDITION_NOT_MET",
    );
  });

  it("records nothing when it refuses", async () => {
    const id = await newInstance(ASSIGNEE);

    await errorCode(act(id, startId, BYSTANDER));

    const [row] = await db
      .select({ currentState: entityInstances.currentState })
      .from(entityInstances)
      .where(eq(entityInstances.id, id));
    expect(row?.currentState).toBe("draft");
    const events = await withTenantContext(TENANT, (tx) =>
      tx.select().from(workflowEvents).where(eq(workflowEvents.instanceId, id)),
    );
    expect(events).toHaveLength(0);
  });

  it("follows a reassignment: the old assignee loses it and the new one gains it", async () => {
    const id = await newInstance(ASSIGNEE);
    await db
      .update(entityInstances)
      .set({ assignedTo: NEW_ASSIGNEE })
      .where(eq(entityInstances.id, id));

    expect(await errorCode(act(id, startId, ASSIGNEE))).toBe(
      "CONDITION_NOT_MET",
    );
    expect((await act(id, startId, NEW_ASSIGNEE)).toState).toBe("doing");
  });

  it("offers the transition in the available list only to the assignee", async () => {
    const id = await newInstance(ASSIGNEE);

    expect(await labelsFor(id, ASSIGNEE, ["agent"])).toEqual(["start"]);
    expect(await labelsFor(id, BYSTANDER, ["agent"])).toEqual([]);
    expect(await labelsFor(id, undefined, ["agent"])).toEqual([]);
  });
});

describe("the role list does not bypass actor_is_assignee", () => {
  it("refuses an admin who is not the assignee on the assignee transition", async () => {
    const id = await newInstance(ASSIGNEE);

    expect(await errorCode(act(id, startId, BYSTANDER, ["admin"]))).toBe(
      "CONDITION_NOT_MET",
    );
  });

  it("lets that admin in through the second, role-only transition, and an agent cannot use it", async () => {
    const id = await newInstance(ASSIGNEE);

    expect(await errorCode(act(id, adminStartId, BYSTANDER, ["agent"]))).toBe(
      "TRANSITION_FORBIDDEN",
    );
    expect((await act(id, adminStartId, BYSTANDER, ["admin"])).toState).toBe(
      "doing",
    );
  });

  it("lists the admin transition for an admin and not the assignee transition", async () => {
    const id = await newInstance(ASSIGNEE);

    expect(await labelsFor(id, BYSTANDER, ["admin"])).toEqual(["admin_start"]);
  });
});

describe("tenant isolation", () => {
  it("does not let another tenant act on the record, even as its assignee", async () => {
    const id = await newInstance(ASSIGNEE);

    const code = await errorCode(
      act(id, startId, ASSIGNEE, ["agent"], OTHER_TENANT),
    );

    expect(code).not.toBeNull();
    const [row] = await db
      .select({ currentState: entityInstances.currentState })
      .from(entityInstances)
      .where(eq(entityInstances.id, id));
    expect(row?.currentState).toBe("draft");
  });
});
