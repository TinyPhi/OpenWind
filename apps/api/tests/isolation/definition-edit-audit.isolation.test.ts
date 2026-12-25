/**
 * #1248 (ADR-028 Decision 3): every edit to a workflow's or entity type's definition writes an
 * admin_audit_log entry in the same transaction, with the actor, the object and the old and new
 * definition values, and never record data. Real Postgres and the real route handlers; only auth
 * is stood in for. Migration 0174's CHECK constraint is exercised by every insert.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import {
  db,
  tenants,
  withTenantContext,
  adminAuditLog,
  entityTypes,
  entityFields,
} from "@platform/db";
import type { AuthContext } from "@platform/auth";
import { createEntityType, createEntity } from "@platform/entity-engine";
import { createWorkflow, addWorkflowState } from "@platform/workflow-engine";

vi.mock("@platform/auth", () => ({
  requireAuth: () => async (_c: Context, next: Next) => {
    await next();
  },
  requireRole: () => async (_c: Context, next: Next) => {
    await next();
  },
}));

const { createStateHandler } =
  await import("../../src/routes/workflows/states/create-state.js");
const { updateStateHandler } =
  await import("../../src/routes/workflows/states/update-state.js");
const { deleteStateHandler } =
  await import("../../src/routes/workflows/states/delete-state.js");
const { createTransitionHandler } =
  await import("../../src/routes/workflows/transitions/create-transition.js");
const { deleteTransitionHandler } =
  await import("../../src/routes/workflows/transitions/delete-transition.js");
const { canvasSaveHandler } =
  await import("../../src/routes/workflows/canvas.js");
const { createEntityFieldHandler } =
  await import("../../src/routes/entity-types/fields/create-field.js");
const { updateEntityFieldHandler } =
  await import("../../src/routes/entity-types/fields/update-field.js");
const { deleteEntityFieldHandler } =
  await import("../../src/routes/entity-types/fields/delete-field.js");

const TENANT = "aaaaaaaa-1248-4000-a000-000000000001";
const OTHER = "bbbbbbbb-1248-4000-b000-000000000002";
const ADMIN = "u-1248-admin";
const SECRET_RECORD_VALUE = "RECORD-VALUE-MUST-NOT-APPEAR-IN-AUDIT";

let typeId: string;
let workflowId: string;

function app(
  tenantId: string,
  userId = ADMIN,
): Hono<{ Variables: { auth: AuthContext; typeId: string } }> {
  const a = new Hono<{ Variables: { auth: AuthContext; typeId: string } }>();
  a.use("*", async (c, next) => {
    c.set("auth", {
      tenantId,
      userId,
      roles: ["admin"],
      email: "admin@example.com",
    });
    c.set("typeId", typeId);
    await next();
  });
  a.post("/workflows/:id/states", ...createStateHandler);
  a.patch("/workflows/:id/states/:stateId", ...updateStateHandler);
  a.delete("/workflows/:id/states/:stateId", ...deleteStateHandler);
  a.post("/workflows/:id/transitions", ...createTransitionHandler);
  a.delete(
    "/workflows/:id/transitions/:transitionId",
    ...deleteTransitionHandler,
  );
  a.put("/workflows/:id/canvas", ...canvasSaveHandler);
  a.post("/fields", ...createEntityFieldHandler);
  a.patch("/fields/:fieldId", ...updateEntityFieldHandler);
  a.delete("/fields/:fieldId", ...deleteEntityFieldHandler);
  return a;
}

async function send(
  method: string,
  path: string,
  body?: unknown,
  tenantId = TENANT,
): Promise<{ status: number; json: { data?: Record<string, unknown> } }> {
  const res = await app(tenantId).request(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    json: text ? (JSON.parse(text) as { data?: Record<string, unknown> }) : {},
  };
}

interface Entry {
  action: string;
  actorId: string;
  actorType: string;
  resourceType: string;
  resourceId: string;
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
}

async function entries(tenantId = TENANT): Promise<Entry[]> {
  const rows = await withTenantContext(tenantId, (tx) =>
    tx
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.tenantId, tenantId))
      .orderBy(adminAuditLog.createdAt),
  );
  return rows as unknown as Entry[];
}

async function entriesFor(action: string): Promise<Entry[]> {
  return (await entries()).filter((e) => e.action === action);
}

async function clearAudit(): Promise<void> {
  // append-only for app_user, so the superuser connection does the clean-up
  await db.execute(
    sql`DELETE FROM admin_audit_log WHERE tenant_id IN (${TENANT}, ${OTHER})`,
  );
}

async function sweepTenant(tenantId: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM entity_fields WHERE entity_type_id IN
      (SELECT id FROM entity_types WHERE tenant_id = ${tenantId})
  `);
  const tables = await db.execute<{ table_name: string }>(sql`
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_name = c.table_name AND t.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
      AND t.table_type = 'BASE TABLE' AND c.table_name <> 'tenants'
  `);
  for (let pass = 0; pass < 4; pass++) {
    for (const { table_name } of tables) {
      await db
        .execute(
          sql`DELETE FROM ${sql.identifier(table_name)} WHERE tenant_id = ${tenantId}`,
        )
        .catch((err: unknown) => {
          if (pass === 3) {
            console.warn(`sweep: could not clear ${table_name}`, String(err));
          }
        });
    }
  }
}

let openStateId: string;
let doneStateId: string;

beforeAll(async () => {
  for (const id of [TENANT, OTHER]) {
    await sweepTenant(id);
    await db
      .insert(tenants)
      .values({ id, name: "#1248", slug: `def-audit-${id}` })
      .onConflictDoNothing();
  }
  typeId = (
    await createEntityType(db, TENANT, {
      name: `audit_ticket_${Date.now()}`,
      plural: "audit_tickets",
      allowCustomFields: true,
    })
  ).id;
  const wf = await withTenantContext(TENANT, (tx) =>
    createWorkflow(tx, TENANT, ADMIN, {
      entityTypeId: typeId,
      name: "Definition audit",
      initialState: "open",
    }),
  );
  workflowId = wf.id;
  const caller = { userId: ADMIN, isGlobalAdmin: true };
  const open = await withTenantContext(TENANT, (tx) =>
    addWorkflowState(tx, TENANT, workflowId, caller, {
      name: "open",
      label: "Open",
      isTerminal: false,
    }),
  );
  const done = await withTenantContext(TENANT, (tx) =>
    addWorkflowState(tx, TENANT, workflowId, caller, {
      name: "done",
      label: "Done",
      isTerminal: true,
    }),
  );
  openStateId = open.id;
  doneStateId = done.id;
  // A record whose value must never show up in an audit entry.
  await withTenantContext(TENANT, (tx) =>
    createEntity(tx, TENANT, {
      entityTypeId: typeId,
      fields: { title: SECRET_RECORD_VALUE },
      createdBy: ADMIN,
      workflowId,
      currentState: "open",
    }),
  );
  await clearAudit();
});

afterAll(async () => {
  await clearAudit();
  await sweepTenant(TENANT);
  await sweepTenant(OTHER);
  await db.delete(entityFields).where(eq(entityFields.entityTypeId, typeId));
  await db.delete(entityTypes).where(eq(entityTypes.id, typeId));
  await db.delete(tenants).where(eq(tenants.id, TENANT));
  await db.delete(tenants).where(eq(tenants.id, OTHER));
});

describe("state edits are audited (#1248)", () => {
  let waitingId: string;

  it("adding a state writes state_added with the new definition and the actor", async () => {
    await clearAudit();
    const res = await send("POST", `/workflows/${workflowId}/states`, {
      name: "waiting",
      label: "Waiting",
      slaHours: 8,
      sortOrder: 5,
    });
    expect(res.status).toBe(201);
    waitingId = String(res.json.data?.["id"]);

    const [entry] = await entriesFor("workflow.state_added");
    expect(entry).toMatchObject({
      actorId: ADMIN,
      actorType: "user",
      resourceType: "workflow",
      resourceId: workflowId,
      beforeSnapshot: null,
    });
    expect(entry?.afterSnapshot).toEqual({
      [waitingId]: {
        name: "waiting",
        label: "Waiting",
        // the column default, since the request named no colour
        color: "#888780",
        isTerminal: false,
        slaHours: 8,
        sortOrder: 5,
      },
    });
  });

  it("changing the label writes state_updated with only the changed attribute, old and new", async () => {
    await clearAudit();
    const res = await send(
      "PATCH",
      `/workflows/${workflowId}/states/${waitingId}`,
      { label: "Waiting on customer" },
    );
    expect(res.status).toBe(200);

    const [entry] = await entriesFor("workflow.state_updated");
    expect(entry?.beforeSnapshot).toEqual({
      [waitingId]: { label: "Waiting" },
    });
    expect(entry?.afterSnapshot).toEqual({
      [waitingId]: { label: "Waiting on customer" },
    });
    expect(entry?.metadata).toEqual({
      states: [{ stateId: waitingId, name: "waiting", renamed: false }],
    });
    expect(await entriesFor("workflow.sla_hours_updated")).toEqual([]);
  });

  it("changing the SLA hours writes sla_hours_updated with old and new hours", async () => {
    await clearAudit();
    await send("PATCH", `/workflows/${workflowId}/states/${waitingId}`, {
      slaHours: 24,
    });

    const [entry] = await entriesFor("workflow.sla_hours_updated");
    expect(entry?.beforeSnapshot).toEqual({ [waitingId]: { slaHours: 8 } });
    expect(entry?.afterSnapshot).toEqual({ [waitingId]: { slaHours: 24 } });
    expect(await entriesFor("workflow.state_updated")).toEqual([]);
  });

  it("renaming a state is flagged as a rename", async () => {
    await clearAudit();
    const res = await send(
      "PATCH",
      `/workflows/${workflowId}/states/${waitingId}`,
      { name: "on_hold" },
    );
    expect(res.status).toBe(200);

    const [entry] = await entriesFor("workflow.state_updated");
    expect(entry?.beforeSnapshot).toEqual({ [waitingId]: { name: "waiting" } });
    expect(entry?.afterSnapshot).toEqual({ [waitingId]: { name: "on_hold" } });
    expect(entry?.metadata).toEqual({
      states: [{ stateId: waitingId, name: "on_hold", renamed: true }],
    });
  });

  it("an edit that changes nothing writes nothing", async () => {
    await clearAudit();
    const res = await send(
      "PATCH",
      `/workflows/${workflowId}/states/${waitingId}`,
      { label: "Waiting on customer", slaHours: 24 },
    );
    expect(res.status).toBe(200);
    expect(await entries()).toEqual([]);
  });

  it("a refused edit leaves no entry (rolled back with the write)", async () => {
    await clearAudit();
    const res = await send(
      "PATCH",
      `/workflows/${workflowId}/states/${waitingId}`,
      { name: "open", label: "Changed too" },
    );
    expect(res.status).toBe(409);
    expect(await entries()).toEqual([]);
  });

  it("removing a state writes state_removed with the definition it had", async () => {
    await clearAudit();
    const res = await send(
      "DELETE",
      `/workflows/${workflowId}/states/${waitingId}`,
    );
    expect(res.status).toBe(204);

    const [entry] = await entriesFor("workflow.state_removed");
    expect(entry?.afterSnapshot).toBeNull();
    expect(entry?.beforeSnapshot).toEqual({
      [waitingId]: {
        name: "on_hold",
        label: "Waiting on customer",
        color: "#888780",
        isTerminal: false,
        slaHours: 24,
        sortOrder: 5,
      },
    });
  });
});

describe("transition edits are audited (#1248)", () => {
  it("adding and removing a transition write transition_added and transition_removed", async () => {
    await clearAudit();
    const created = await send("POST", `/workflows/${workflowId}/transitions`, {
      fromState: "open",
      toState: "done",
      label: "Finish",
      requiresComment: true,
      requiresFields: ["title"],
    });
    expect(created.status).toBe(201);
    const transitionId = String(created.json.data?.["id"]);

    const [added] = await entriesFor("workflow.transition_added");
    expect(added).toMatchObject({
      actorId: ADMIN,
      resourceType: "workflow",
      resourceId: workflowId,
      beforeSnapshot: null,
    });
    expect(added?.afterSnapshot).toEqual({
      [transitionId]: {
        fromState: "open",
        toState: "done",
        label: "Finish",
        requiresComment: true,
        requiresFields: ["title"],
        servicePermitted: false,
      },
    });

    await clearAudit();
    const removed = await send(
      "DELETE",
      `/workflows/${workflowId}/transitions/${transitionId}`,
    );
    expect(removed.status).toBe(204);
    const [gone] = await entriesFor("workflow.transition_removed");
    expect(gone?.afterSnapshot).toBeNull();
    expect(gone?.beforeSnapshot).toEqual({
      [transitionId]: expect.objectContaining({
        fromState: "open",
        toState: "done",
      }),
    });
  });
});

describe("a canvas save is audited (#1248)", () => {
  it("writes one entry per kind of change, and nothing for a save that changes nothing", async () => {
    const wf = await withTenantContext(TENANT, async (tx) => {
      const { getWorkflow } = await import("@platform/workflow-engine");
      return getWorkflow(tx, TENANT, workflowId, {
        userId: ADMIN,
        isGlobalAdmin: true,
      });
    });
    const states = wf.states.map((s) => ({
      id: s.id,
      name: s.name,
      label: s.label,
      color: s.color,
      isTerminal: s.isTerminal,
      slaHours: s.slaHours,
      sortOrder: s.sortOrder,
    }));

    await clearAudit();
    const noop = await send("PUT", `/workflows/${workflowId}/canvas`, {
      states,
      transitions: [],
    });
    expect(noop.status).toBe(200);
    expect(await entries()).toEqual([]);

    const res = await send("PUT", `/workflows/${workflowId}/canvas`, {
      states: [
        ...states.map((s) =>
          s.id === openStateId ? { ...s, slaHours: 6, label: "Opened" } : s,
        ),
        {
          id: "__new_s1",
          name: "review",
          label: "Review",
          isTerminal: false,
          sortOrder: 9,
        },
      ],
      transitions: [
        {
          id: "__new_t1",
          fromState: "open",
          toState: "review",
          label: "Send to review",
          allowedRoles: [],
          requiresComment: false,
          requiresFields: [],
        },
      ],
    });
    expect(res.status).toBe(200);

    expect((await entriesFor("workflow.state_added")).length).toBe(1);
    expect((await entriesFor("workflow.state_updated")).length).toBe(1);
    expect((await entriesFor("workflow.sla_hours_updated")).length).toBe(1);
    expect((await entriesFor("workflow.transition_added")).length).toBe(1);
    const [updated] = await entriesFor("workflow.state_updated");
    expect(updated?.beforeSnapshot).toEqual({
      [openStateId]: { label: "Open" },
    });
    expect(updated?.afterSnapshot).toEqual({
      [openStateId]: { label: "Opened" },
    });

    await clearAudit();
    const afterSave = await withTenantContext(TENANT, async (tx) => {
      const { getWorkflow } = await import("@platform/workflow-engine");
      return getWorkflow(tx, TENANT, workflowId, {
        userId: ADMIN,
        isGlobalAdmin: true,
      });
    });
    const review = afterSave.states.find((s) => s.name === "review");
    const removal = await send("PUT", `/workflows/${workflowId}/canvas`, {
      states: afterSave.states
        .filter((s) => s.id !== review?.id)
        .map((s) => ({
          id: s.id,
          name: s.name,
          label: s.label,
          color: s.color,
          isTerminal: s.isTerminal,
          slaHours: s.slaHours,
          sortOrder: s.sortOrder,
        })),
      transitions: [],
    });
    expect(removal.status).toBe(200);
    expect((await entriesFor("workflow.state_removed")).length).toBe(1);
    expect((await entriesFor("workflow.transition_removed")).length).toBe(1);
    expect(doneStateId).toBeTruthy();
  });
});

describe("entity field edits are audited (#1248)", () => {
  it("adding, changing and removing a field write entity_field entries with old and new definitions", async () => {
    await clearAudit();
    const created = await send("POST", "/fields", {
      name: "amount",
      label: "Amount",
      fieldType: "number",
      config: { min: 0 },
      sensitivity: "financial",
    });
    expect(created.status).toBe(201);
    const fieldId = String(created.json.data?.["id"]);

    const [added] = await entriesFor("entity_field.added");
    expect(added).toMatchObject({
      actorId: ADMIN,
      resourceType: "entity_field",
      resourceId: fieldId,
      beforeSnapshot: null,
    });
    expect(added?.afterSnapshot).toMatchObject({
      name: "amount",
      label: "Amount",
      fieldType: "number",
      config: { min: 0 },
      sensitivity: "financial",
    });
    expect(added?.metadata).toMatchObject({
      entityTypeId: typeId,
      fieldName: "amount",
    });

    await clearAudit();
    const patched = await send("PATCH", `/fields/${fieldId}`, {
      label: "Total amount",
      config: { min: 1 },
    });
    expect(patched.status).toBe(200);
    const [updated] = await entriesFor("entity_field.updated");
    expect(updated?.beforeSnapshot).toEqual({
      label: "Amount",
      config: { min: 0 },
    });
    expect(updated?.afterSnapshot).toEqual({
      label: "Total amount",
      config: { min: 1 },
    });
    expect(updated?.metadata).toMatchObject({
      changed: ["label", "config"],
    });

    await clearAudit();
    const same = await send("PATCH", `/fields/${fieldId}`, {
      label: "Total amount",
    });
    expect(same.status).toBe(200);
    expect(await entries()).toEqual([]);

    const removed = await send("DELETE", `/fields/${fieldId}`);
    expect(removed.status).toBe(204);
    const [gone] = await entriesFor("entity_field.removed");
    expect(gone?.afterSnapshot).toBeNull();
    expect(gone?.beforeSnapshot).toMatchObject({
      name: "amount",
      label: "Total amount",
    });
  });
});

describe("the entries hold definitions only, and stay in their tenant (#1248)", () => {
  it("no entry contains a record's value", async () => {
    const all = JSON.stringify(
      (await entries()).map((e) => [
        e.beforeSnapshot,
        e.afterSnapshot,
        e.metadata,
      ]),
    );
    expect(all).not.toContain(SECRET_RECORD_VALUE);
  });

  it("another tenant cannot edit this tenant's definition, and sees none of its entries", async () => {
    await clearAudit();
    const foreign = await send(
      "POST",
      `/workflows/${workflowId}/states`,
      { name: "intruder", label: "Intruder" },
      OTHER,
    );
    expect(foreign.status).toBe(404);
    expect(await entries()).toEqual([]);
    expect(await entries(OTHER)).toEqual([]);

    await send("POST", `/workflows/${workflowId}/states`, {
      name: "visible_to_owner_only",
      label: "Owner only",
    });
    expect((await entries()).length).toBeGreaterThan(0);
    expect(await entries(OTHER)).toEqual([]);
    const crossRead = await withTenantContext(OTHER, (tx) =>
      tx
        .select({ id: adminAuditLog.id })
        .from(adminAuditLog)
        .where(and(eq(adminAuditLog.resourceId, workflowId))),
    );
    expect(crossRead).toEqual([]);
  });
});
