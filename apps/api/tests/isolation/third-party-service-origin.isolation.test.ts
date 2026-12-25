/**
 * #1473 — a service key has no OIDC client, so the records it creates carry no
 * origin tag. entity_instances and workflow_events both require all three
 * origin columns or none (migration 0091), so a service create, sub-ticket or
 * comment that set origin_mechanism without a client id used to fail with 500.
 * Real Postgres, RLS and app_user enforced; auth and the service identity are
 * set by a stub middleware, as in the other third-party isolation suites.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  tenants,
  entityInstances,
  workflowEvents,
  withTenantContext,
} from "@platform/db";
import { createEntityType } from "@platform/entity-engine";
import { createWorkflow, addWorkflowState } from "@platform/workflow-engine";
import type { AuthContext, ActingPersonContext } from "@platform/auth";
import { createThirdPartyTicketHandler } from "../../src/routes/third-party/tickets.js";
import { createThirdPartyCommentHandler } from "../../src/routes/third-party/comments.js";
import { createThirdPartyChildHandler } from "../../src/routes/third-party/children.js";

const TENANT = "eeeeeeee-1473-4000-e000-000000000021";
const KEY_ID = "eeeeeeee-1473-4000-e000-0000000000b2";
const SERVICE_ACTOR = "service:eeeeeeee-1473-4000-e000-0000000000a2";

let entityTypeId: string;
let workflowId: string;

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT,
    name: "Svc Origin Tenant",
    slug: `svc-origin-${TENANT}`,
  });
  const entityType = await createEntityType(db, null, {
    name: `svc_origin_test_${Date.now()}`,
    plural: "svc_origin_tests",
    allowCustomFields: true,
  });
  entityTypeId = entityType.id;
  const workflow = await createWorkflow(db, TENANT, "test-actor", {
    entityTypeId,
    name: `svc_origin_workflow_${Date.now()}`,
    initialState: "open",
  });
  workflowId = workflow.id;
  await addWorkflowState(
    db,
    TENANT,
    workflowId,
    { userId: "test-actor", isGlobalAdmin: true },
    { name: "open", label: "Open", isTerminal: false, sortOrder: 0 },
  );
});

afterAll(async () => {
  await db.delete(tenants).where(inArray(tenants.id, [TENANT]));
});

type Vars = {
  Variables: { auth: AuthContext; actingPerson: ActingPersonContext };
};

function makeServiceApp(): Hono<Vars> {
  const app = new Hono<Vars>();
  app.use("*", async (c: Context<Vars>, next: Next) => {
    c.set("auth", {
      userId: `apikey:${KEY_ID}`,
      tenantId: TENANT,
      roles: [
        "entity:ticket:create",
        "entity:ticket:comment",
        "entity:ticket:subticket",
      ],
      email: "",
      displayName: "API Key",
    });
    c.set("actingPerson", {
      userId: SERVICE_ACTOR,
      email: "",
      displayName: "AssetFlow maintenance",
      orgId: undefined,
      isService: true,
    });
    await next();
  });
  app.post("/tickets", ...createThirdPartyTicketHandler);
  app.post("/tickets/:id/comments", ...createThirdPartyCommentHandler);
  app.post("/tickets/:id/children", ...createThirdPartyChildHandler);
  return app;
}

const DUE_DATE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

async function originOf(instanceId: string): Promise<unknown> {
  const [row] = await withTenantContext(TENANT, (tx) =>
    tx
      .select({
        mechanism: entityInstances.originMechanism,
        clientId: entityInstances.originOidcClientId,
        performer: entityInstances.originPerformerUserId,
      })
      .from(entityInstances)
      .where(eq(entityInstances.id, instanceId)),
  );
  return row;
}

const UNTAGGED = { mechanism: null, clientId: null, performer: null };

describe("records created by a service key carry no origin tag (#1473)", () => {
  let ticketId: string;

  beforeAll(async () => {
    const res = await makeServiceApp().request("/tickets", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `svc-origin-create-${Date.now()}`,
      },
      body: JSON.stringify({
        workflowId,
        assignedTo: "some-assignee",
        dueDate: DUE_DATE,
        remark: "created by a service",
      }),
    });
    expect(res.status).toBe(201);
    ticketId = ((await res.json()) as { data: { id: string } }).data.id;
  });

  it("creates the ticket with all three origin columns null", async () => {
    expect(await originOf(ticketId)).toEqual(UNTAGGED);
  });

  it("posts a comment whose workflow event has all three origin columns null", async () => {
    const res = await makeServiceApp().request(
      `/tickets/${ticketId}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "work order accepted" }),
      },
    );
    expect(res.status).toBe(201);
    const eventId = ((await res.json()) as { data: { id: string } }).data.id;
    const [event] = await withTenantContext(TENANT, (tx) =>
      tx
        .select({
          mechanism: workflowEvents.originMechanism,
          clientId: workflowEvents.originOidcClientId,
          performer: workflowEvents.originPerformerUserId,
        })
        .from(workflowEvents)
        .where(
          and(
            eq(workflowEvents.id, eventId),
            eq(workflowEvents.tenantId, TENANT),
          ),
        ),
    );
    expect(event).toEqual(UNTAGGED);
  });

  it("creates a sub-ticket with all three origin columns null", async () => {
    const res = await makeServiceApp().request(
      `/tickets/${ticketId}/children`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `svc-origin-child-${Date.now()}`,
        },
        body: JSON.stringify({
          entityTypeId,
          assignedTo: "some-assignee",
          dueDate: DUE_DATE,
          remark: "sub-ticket by a service",
        }),
      },
    );
    expect(res.status).toBe(201);
    const childId = ((await res.json()) as { data: { id: string } }).data.id;
    expect(await originOf(childId)).toEqual(UNTAGGED);
  });
});
