/**
 * Real-Postgres tests for integration contract T20 (docs/specs/integration-contract.md D9, R17, V6):
 * a service makes only the transitions its workflow marks service-permitted, and no transition into
 * a final step can carry the flag. RLS + app_user are enforced (not mocked).
 *
 *   - a transition added without the flag reads back false
 *   - a service is refused (403) on an unflagged transition and nothing is recorded
 *   - a service may make a flagged transition; a person is unaffected by the flag
 *   - a service in another tenant gets 404 for this tenant's ticket
 *   - the save checks refuse the flag on a transition into a final step, and refuse making a step
 *     final while a flagged transition leads into it
 *   - adding a final step that a flagged transition already leads into is refused, and a service is
 *     refused at run time on a flagged transition into a final step
 *   - another tenant cannot read or change the column under RLS
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  adminAuditLog,
  tenants,
  entityInstances,
  workflowEvents,
  workflowStates,
  workflowTransitions,
  withTenantContext,
} from "@platform/db";
import { createEntityType, createEntity } from "@platform/entity-engine";
import {
  createWorkflow,
  addWorkflowState,
  addWorkflowTransition,
  updateWorkflowTransition,
  updateWorkflowState,
} from "@platform/workflow-engine";
import type { AuthContext, ActingPersonContext } from "@platform/auth";
import { executeThirdPartyTransitionHandler } from "../../src/routes/third-party/transitions.js";

const TENANT = "aaaaaaaa-0020-4000-a000-000000000020";
const OTHER_TENANT = "bbbbbbbb-0020-4000-b000-000000000020";
const SERVICE = "service:5e5e5e5e-0020-4000-8000-000000000020";
const PERSON = "service-permitted-person";
const KEY_ID = "77777777-0020-4000-8000-000000000020";
const caller = { userId: "test-actor", isGlobalAdmin: true };

let workflowId = "";
let waitingStateId = "";
let flaggedToWaitingId = "";
let unflaggedToReviewId = "";
let unflaggedToClosedId = "";
let svcUnflaggedTicket = "";
let svcFlaggedTicket = "";
let personTicket = "";
let crossTenantTicket = "";
let legacyFlaggedToClosedId = "";
let svcTerminalTicket = "";

beforeAll(async () => {
  await db.insert(tenants).values([
    {
      id: TENANT,
      name: "Service Permitted A",
      slug: `service-permitted-a-${TENANT}`,
    },
    {
      id: OTHER_TENANT,
      name: "Service Permitted B",
      slug: `service-permitted-b-${OTHER_TENANT}`,
    },
  ]);

  const entityType = await createEntityType(db, null, {
    name: `service_permitted_test_${Date.now()}`,
    plural: "service_permitted_tests",
    allowCustomFields: true,
  });
  const workflow = await createWorkflow(db, TENANT, "test-actor", {
    entityTypeId: entityType.id,
    name: `service_permitted_workflow_${Date.now()}`,
    initialState: "open",
  });
  workflowId = workflow.id;

  await addWorkflowState(db, TENANT, workflowId, caller, {
    name: "open",
    label: "Open",
    isTerminal: false,
    sortOrder: 0,
  });
  const waiting = await addWorkflowState(db, TENANT, workflowId, caller, {
    name: "waiting",
    label: "Waiting on source",
    isTerminal: false,
    sortOrder: 1,
  });
  waitingStateId = waiting.id;
  await addWorkflowState(db, TENANT, workflowId, caller, {
    name: "review",
    label: "Review",
    isTerminal: false,
    sortOrder: 2,
  });
  await addWorkflowState(db, TENANT, workflowId, caller, {
    name: "closed",
    label: "Closed",
    isTerminal: true,
    sortOrder: 3,
  });

  flaggedToWaitingId = (
    await addWorkflowTransition(db, TENANT, workflowId, caller, {
      fromState: "open",
      toState: "waiting",
      servicePermitted: true,
    })
  ).id;
  unflaggedToReviewId = (
    await addWorkflowTransition(db, TENANT, workflowId, caller, {
      fromState: "open",
      toState: "review",
    })
  ).id;
  unflaggedToClosedId = (
    await addWorkflowTransition(db, TENANT, workflowId, caller, {
      fromState: "open",
      toState: "closed",
    })
  ).id;

  const ticket = async (createdBy: string): Promise<string> =>
    (
      await createEntity(db, TENANT, {
        entityTypeId: entityType.id,
        fields: {},
        createdBy,
        workflowId,
        currentState: "open",
      })
    ).id;
  svcUnflaggedTicket = await ticket(SERVICE);
  svcFlaggedTicket = await ticket(SERVICE);
  personTicket = await ticket(PERSON);
  crossTenantTicket = await ticket(SERVICE);

  // A flagged transition into a final step, written straight to the table as data from before a save
  // check existed could look. Only the run-time guard in executeTransition stands in its way.
  const [legacy] = await db
    .insert(workflowTransitions)
    .values({
      tenantId: TENANT,
      workflowId,
      fromState: "open",
      toState: "closed",
      label: "Legacy close",
      servicePermitted: true,
    })
    .returning({ id: workflowTransitions.id });
  legacyFlaggedToClosedId = legacy?.id ?? "";
  svcTerminalTicket = await ticket(SERVICE);
});

afterAll(async () => {
  await db.delete(tenants).where(inArray(tenants.id, [TENANT, OTHER_TENANT]));
});

type Vars = {
  Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
};

function makeApp(actingPersonId: string, tenantId: string = TENANT) {
  const app = new Hono<Vars>();
  const isService = actingPersonId.startsWith("service:");
  app.use("*", async (c: Context<Vars>, next: Next) => {
    c.set("auth", {
      userId: `apikey:${KEY_ID}`,
      tenantId,
      roles: ["entity:ticket:transition"],
      email: "",
      displayName: "API Key 77777777",
      orgId: "org-t20",
    });
    c.set("actingPerson", {
      userId: actingPersonId,
      email: isService ? "" : `${actingPersonId}@example.com`,
      displayName: actingPersonId,
      orgId: "org-t20",
      ...(isService && { isService: true }),
    });
    await next();
  });
  app.post("/tickets/:id/transitions", ...executeThirdPartyTransitionHandler);
  return app;
}

function postTransition(
  app: Hono<Vars>,
  ticketId: string,
  transitionId: string,
): Promise<Response> {
  return Promise.resolve(
    app.request(`/tickets/${ticketId}/transitions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": `t20-${ticketId}-${transitionId}`,
      },
      body: JSON.stringify({ transitionId }),
    }),
  );
}

async function stateOf(ticketId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ currentState: entityInstances.currentState })
    .from(entityInstances)
    .where(eq(entityInstances.id, ticketId));
  return row?.currentState ?? undefined;
}

describe("servicePermitted on workflow transitions (T20)", () => {
  it("reads back false for a transition added without the flag, through app_user and RLS", async () => {
    const rows = await withTenantContext(TENANT, (tx) =>
      tx
        .select({
          id: workflowTransitions.id,
          servicePermitted: workflowTransitions.servicePermitted,
        })
        .from(workflowTransitions)
        .where(
          and(
            eq(workflowTransitions.tenantId, TENANT),
            eq(workflowTransitions.workflowId, workflowId),
          ),
        ),
    );
    const byId = new Map(rows.map((r) => [r.id, r.servicePermitted]));
    expect(byId.get(unflaggedToReviewId)).toBe(false);
    expect(byId.get(flaggedToWaitingId)).toBe(true);
  });

  it("refuses a service on a transition that is not service-permitted, and records no transition", async () => {
    // Creating the work item already wrote its own event, so count what the refused call adds.
    const eventsOf = () =>
      db
        .select({ id: workflowEvents.id })
        .from(workflowEvents)
        .where(eq(workflowEvents.instanceId, svcUnflaggedTicket));
    const before = (await eventsOf()).length;
    const res = await postTransition(
      makeApp(SERVICE),
      svcUnflaggedTicket,
      unflaggedToReviewId,
    );
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("TRANSITION_FORBIDDEN");
    expect(await stateOf(svcUnflaggedTicket)).toBe("open");
    expect(await eventsOf()).toHaveLength(before);
  });

  it("lets a service make a service-permitted transition", async () => {
    const res = await postTransition(
      makeApp(SERVICE),
      svcFlaggedTicket,
      flaggedToWaitingId,
    );
    expect(res.status).toBe(201);
    expect(await stateOf(svcFlaggedTicket)).toBe("waiting");
  });

  // #1473: the transition is audited as the registered service, with the key id in metadata.
  it("audits a service's service-permitted transition as the service, with the key id", async () => {
    const rows = await db
      .select()
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.tenantId, TENANT),
          eq(adminAuditLog.action, "transition.executed"),
          eq(adminAuditLog.resourceId, svcFlaggedTicket),
          sql`${adminAuditLog.metadata} ->> 'apiKeyId' = ${KEY_ID}`,
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "service",
      actorId: SERVICE,
      actingPersonId: null,
      metadata: { transitionId: flaggedToWaitingId, apiKeyId: KEY_ID },
    });
  });

  it("leaves a person's transition unaffected by the flag", async () => {
    const res = await postTransition(
      makeApp(PERSON),
      personTicket,
      unflaggedToClosedId,
    );
    expect(res.status).toBe(201);
    expect(await stateOf(personTicket)).toBe("closed");
  });

  it("returns 404 to a service in another tenant, even on a service-permitted transition", async () => {
    const res = await postTransition(
      makeApp(SERVICE, OTHER_TENANT),
      crossTenantTicket,
      flaggedToWaitingId,
    );
    expect(res.status).toBe(404);
    expect(await stateOf(crossTenantTicket)).toBe("open");
  });

  it("refuses adding a service-permitted transition into a final step, and inserts nothing", async () => {
    await expect(
      addWorkflowTransition(db, TENANT, workflowId, caller, {
        fromState: "review",
        toState: "closed",
        servicePermitted: true,
      }),
    ).rejects.toMatchObject({ code: "SERVICE_PERMITTED_TERMINAL" });
    const rows = await db
      .select({ id: workflowTransitions.id })
      .from(workflowTransitions)
      .where(
        and(
          eq(workflowTransitions.workflowId, workflowId),
          eq(workflowTransitions.fromState, "review"),
          eq(workflowTransitions.toState, "closed"),
        ),
      );
    expect(rows).toHaveLength(0);
  });

  it("refuses setting the flag on an existing transition into a final step", async () => {
    await expect(
      updateWorkflowTransition(
        db,
        TENANT,
        workflowId,
        unflaggedToClosedId,
        caller,
        { servicePermitted: true },
      ),
    ).rejects.toMatchObject({ code: "SERVICE_PERMITTED_TERMINAL" });
    const [row] = await db
      .select({ servicePermitted: workflowTransitions.servicePermitted })
      .from(workflowTransitions)
      .where(eq(workflowTransitions.id, unflaggedToClosedId));
    expect(row?.servicePermitted).toBe(false);
  });

  it("refuses making a step final while a service-permitted transition leads into it", async () => {
    await expect(
      updateWorkflowState(db, TENANT, workflowId, waitingStateId, caller, {
        isTerminal: true,
      }),
    ).rejects.toMatchObject({ code: "SERVICE_PERMITTED_TERMINAL" });
    const [row] = await db
      .select({ isTerminal: workflowStates.isTerminal })
      .from(workflowStates)
      .where(eq(workflowStates.id, waitingStateId));
    expect(row?.isTerminal).toBe(false);
  });

  it("refuses adding a final step that a service-permitted transition already leads into", async () => {
    // A transition may name a state before it exists: flag open -> done first, then add "done" as final.
    const early = await addWorkflowTransition(db, TENANT, workflowId, caller, {
      fromState: "open",
      toState: "done",
      servicePermitted: true,
    });
    expect(early.servicePermitted).toBe(true);
    await expect(
      addWorkflowState(db, TENANT, workflowId, caller, {
        name: "done",
        label: "Done",
        color: "#888",
        isTerminal: true,
      }),
    ).rejects.toMatchObject({ code: "SERVICE_PERMITTED_TERMINAL" });
    const states = await db
      .select({ id: workflowStates.id })
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.workflowId, workflowId),
          eq(workflowStates.name, "done"),
        ),
      );
    expect(states).toHaveLength(0);
  });

  it("refuses a service on a flagged transition into a final step at run time, whatever the stored flag", async () => {
    const res = await postTransition(
      makeApp(SERVICE),
      svcTerminalTicket,
      legacyFlaggedToClosedId,
    );
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("TRANSITION_FORBIDDEN");
    expect(await stateOf(svcTerminalTicket)).toBe("open");
  });

  it("does not let another tenant read or change the flag under RLS", async () => {
    const seen = await withTenantContext(OTHER_TENANT, (tx) =>
      tx
        .select({ id: workflowTransitions.id })
        .from(workflowTransitions)
        .where(eq(workflowTransitions.id, flaggedToWaitingId)),
    );
    expect(seen).toHaveLength(0);
    const changed = await withTenantContext(OTHER_TENANT, (tx) =>
      tx
        .update(workflowTransitions)
        .set({ servicePermitted: false })
        .where(eq(workflowTransitions.id, flaggedToWaitingId))
        .returning({ id: workflowTransitions.id }),
    );
    expect(changed).toHaveLength(0);
    const [row] = await db
      .select({ servicePermitted: workflowTransitions.servicePermitted })
      .from(workflowTransitions)
      .where(eq(workflowTransitions.id, flaggedToWaitingId));
    expect(row?.servicePermitted).toBe(true);
  });
});
