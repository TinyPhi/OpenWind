/**
 * A workflow admin (role "user", createdBy of the workflow) can open a record of that workflow, so the
 * record's children and alerts must open too. Real Postgres + RLS, no mocks: list-children.ts,
 * list-alerts.ts and create-alert.ts used a check that leaves out workflow admins.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { eq } from "drizzle-orm";
import {
  db,
  tenants,
  entityTypes,
  entityInstances,
  outboxEvents,
  ticketAlerts,
  workflowEvents,
  workflows,
  workflowStates,
} from "@platform/db";
import { createEntity } from "@platform/entity-engine";
import { createWorkflow } from "@platform/workflow-engine";
import type { AuthContext } from "@platform/auth";
import { listChildrenHandler } from "../../src/routes/entities/list-children.js";
import { listAlertsHandler } from "../../src/routes/entities/list-alerts.js";
import { createAlertHandler } from "../../src/routes/entities/create-alert.js";

const TENANT = "dddddddd-1227-4000-d000-000000000004";
const WORKFLOW_ADMIN = "isolation-children-alerts-workflow-admin";
const STRANGER = "isolation-children-alerts-stranger";

let instanceId: string;

beforeAll(async () => {
  await db.insert(tenants).values({
    id: TENANT,
    name: "Isolation Tenant (workflow admin children and alerts)",
    slug: `isolation-wf-admin-children-${Date.now()}`,
  });
  const [entityType] = await db
    .insert(entityTypes)
    .values({
      tenantId: TENANT,
      name: `isolation_wf_admin_ticket_${Date.now()}`,
      plural: "isolation_wf_admin_tickets",
      allowCustomFields: true,
    })
    .returning();
  if (!entityType) throw new Error("failed to create entity type");

  const workflow = await createWorkflow(db, TENANT, WORKFLOW_ADMIN, {
    entityTypeId: entityType.id,
    name: `isolation_wf_admin_workflow_${Date.now()}`,
    initialState: "open",
  });
  await db.insert(workflowStates).values({
    tenantId: TENANT,
    workflowId: workflow.id,
    name: "open",
    label: "Open",
  });
  const instance = await createEntity(db, TENANT, {
    entityTypeId: entityType.id,
    workflowId: workflow.id,
    fields: {},
    createdBy: "isolation-children-alerts-owner",
  });
  instanceId = instance.id;
});

afterAll(async () => {
  await db.delete(ticketAlerts).where(eq(ticketAlerts.tenantId, TENANT));
  await db.delete(outboxEvents).where(eq(outboxEvents.tenantId, TENANT));
  await db.delete(workflowEvents).where(eq(workflowEvents.tenantId, TENANT));
  await db.delete(entityInstances).where(eq(entityInstances.tenantId, TENANT));
  await db.delete(workflowStates).where(eq(workflowStates.tenantId, TENANT));
  await db.delete(workflows).where(eq(workflows.tenantId, TENANT));
  await db.delete(entityTypes).where(eq(entityTypes.tenantId, TENANT));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
});

function makeApp(userId: string): Hono<{ Variables: { auth: AuthContext } }> {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", {
        tenantId: TENANT,
        userId,
        roles: ["user"],
        email: "t@test.dev",
        displayName: null,
      } as unknown as AuthContext); // only what the handlers read
      await next();
    },
  );
  app.get("/:id/children", ...listChildrenHandler);
  app.get("/:id/alerts", ...listAlertsHandler);
  app.post("/:id/alerts", ...createAlertHandler);
  return app;
}

async function statuses(userId: string): Promise<number[]> {
  const app = makeApp(userId);
  const created = await app.request(`/${instanceId}/alerts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      note: "Follow up",
      fireAt: new Date(Date.now() + 3_600_000).toISOString(),
      scope: "me",
    }),
  });
  const alerts = await app.request(`/${instanceId}/alerts`);
  const children = await app.request(`/${instanceId}/children`);
  return [created.status, alerts.status, children.status];
}

describe("children and alerts of a record in a workflow the caller administers", () => {
  it("open for the workflow admin", async () => {
    expect(await statuses(WORKFLOW_ADMIN)).toEqual([201, 200, 200]);
  });

  it("stay hidden (404) from a user with no link to the record or the workflow", async () => {
    expect(await statuses(STRANGER)).toEqual([404, 404, 404]);
  });
});
