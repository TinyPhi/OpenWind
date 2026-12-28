/**
 * #1473 — a comment and a sub-ticket created by a service key name the same
 * actor on their workflow event as on their admin_audit_log row: the service,
 * the key id in metadata, and no acting person (PR 1555 review). The origin
 * columns of these records are covered by #1558's isolation suites.
 * Real Postgres, RLS and app_user enforced; auth and the service identity are
 * set by a stub middleware, as in the other third-party isolation suites.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  db,
  tenants,
  workflowEvents,
  adminAuditLog,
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
  await db.delete(adminAuditLog).where(eq(adminAuditLog.tenantId, TENANT));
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
      serviceSourceSlug: "assetflow",
    });
    await next();
  });
  app.post("/tickets", ...createThirdPartyTicketHandler);
  app.post("/tickets/:id/comments", ...createThirdPartyCommentHandler);
  app.post("/tickets/:id/children", ...createThirdPartyChildHandler);
  return app;
}

const DUE_DATE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

async function auditRow(action: string): Promise<unknown> {
  const rows = await withTenantContext(TENANT, (tx) =>
    tx
      .select({
        actorType: adminAuditLog.actorType,
        actorId: adminAuditLog.actorId,
        actingPersonId: adminAuditLog.actingPersonId,
        apiKeyId: sql<string | null>`${adminAuditLog.metadata} ->> 'apiKeyId'`,
      })
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.tenantId, TENANT),
          eq(adminAuditLog.action, action),
        ),
      ),
  );
  expect(rows).toHaveLength(1);
  return rows[0];
}

const SERVICE_AUDIT = {
  actorType: "service",
  actorId: SERVICE_ACTOR,
  actingPersonId: null,
  apiKeyId: KEY_ID,
};

describe("events a service key writes name the service as their actor (#1473)", () => {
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
        source: {
          contractVersion: 1,
          externalRef: `svc-event-actor-${Date.now()}`,
          sourceVersion: "v1",
          sourceRevision: 1,
        },
      }),
    });
    expect(res.status).toBe(201);
    ticketId = ((await res.json()) as { data: { id: string } }).data.id;
  });

  it("records the service, its key id and no acting person on a comment's event and audit row", async () => {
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
          triggeredBy: workflowEvents.triggeredBy,
          metadata: workflowEvents.metadata,
        })
        .from(workflowEvents)
        .where(
          and(
            eq(workflowEvents.id, eventId),
            eq(workflowEvents.tenantId, TENANT),
          ),
        ),
    );
    const metadata = event?.metadata;
    expect(event?.triggeredBy).toBe("api");
    expect(metadata).toMatchObject({ actorType: "service", apiKeyId: KEY_ID });
    expect(metadata).not.toHaveProperty("actingPersonId");
    expect(await auditRow("comment.created")).toEqual(SERVICE_AUDIT);
  });

  it("records the service, its key id and no acting person on a sub-ticket's create event and audit row", async () => {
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

    const [created] = await withTenantContext(TENANT, (tx) =>
      tx
        .select({
          triggeredBy: workflowEvents.triggeredBy,
          actorId: workflowEvents.actorId,
          metadata: workflowEvents.metadata,
        })
        .from(workflowEvents)
        .where(
          and(
            eq(workflowEvents.tenantId, TENANT),
            eq(workflowEvents.instanceId, childId),
            isNull(workflowEvents.fromState),
          ),
        ),
    );
    expect(created).toMatchObject({
      triggeredBy: "api",
      actorId: SERVICE_ACTOR,
      metadata: { type: "create", actorType: "service", apiKeyId: KEY_ID },
    });
    expect(created?.metadata).not.toHaveProperty("actingPersonId");
    expect(await auditRow("child.created")).toEqual(SERVICE_AUDIT);
  });
});
