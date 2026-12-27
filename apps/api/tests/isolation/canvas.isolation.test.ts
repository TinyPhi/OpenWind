/**
 * Tenant isolation tests for PUT /workflows/:id/canvas.
 *
 * Verifies that Tenant A cannot modify Tenant B's workflow canvas —
 * the route must return 404 (not 403) to avoid leaking resource existence.
 *
 * Tests run against a real Postgres instance (no mocks).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { db } from "@platform/db";
import {
  workflows,
  workflowStates,
  workflowTransitions,
  entityTypes,
  entityInstances,
  tenants,
  withTenantContext,
} from "@platform/db";
import { canvasSaveHandler } from "../../src/routes/workflows/canvas.js";
import type { AuthContext } from "@platform/auth";

// ── Test tenant IDs ─────────────────────────────────────────────────────────

const TENANT_A = "aaaaaaaa-4444-4000-a000-000000000041";
const TENANT_B = "bbbbbbbb-4444-4000-b000-000000000042";

// ── Shared state ─────────────────────────────────────────────────────────────

let entityTypeId: string;
let workflowIdA: string;
let workflowIdB: string;
let openStateIdA: string; // UUID primary key of Tenant A's "open" state

// ── Setup ────────────────────────────────────────────────────────────────────

beforeAll(async () => {
  const ts = Date.now();

  const [etRow] = await db
    .insert(entityTypes)
    .values({
      tenantId: null,
      name: `canvas_isolation_type_${ts}`,
      plural: `canvas_isolation_types_${ts}`,
      allowCustomFields: false,
    })
    .returning();
  if (!etRow) throw new Error("entity type insert failed");
  entityTypeId = etRow.id;

  const [wfA] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT_A,
      entityTypeId,
      name: "Canvas Isolation Workflow A",
      initialState: "open",
    })
    .returning();
  if (!wfA) throw new Error("workflow A insert failed");
  workflowIdA = wfA.id;

  const [wfB] = await db
    .insert(workflows)
    .values({
      tenantId: TENANT_B,
      entityTypeId,
      name: "Canvas Isolation Workflow B",
      initialState: "open",
    })
    .returning();
  if (!wfB) throw new Error("workflow B insert failed");
  workflowIdB = wfB.id;

  const [stateA] = await db
    .insert(workflowStates)
    .values({
      tenantId: TENANT_A,
      workflowId: workflowIdA,
      name: "open",
      label: "Open",
      sortOrder: 0,
    })
    .returning();
  if (!stateA) throw new Error("state A insert failed");
  openStateIdA = stateA.id;

  await db.insert(workflowStates).values({
    tenantId: TENANT_B,
    workflowId: workflowIdB,
    name: "open",
    label: "Open",
    sortOrder: 0,
  });
});

// ── Teardown ─────────────────────────────────────────────────────────────────

afterAll(async () => {
  await db
    .delete(workflowTransitions)
    .where(eq(workflowTransitions.workflowId, workflowIdA));
  await db
    .delete(workflowTransitions)
    .where(eq(workflowTransitions.workflowId, workflowIdB));
  await db
    .delete(workflowStates)
    .where(eq(workflowStates.workflowId, workflowIdA));
  await db
    .delete(workflowStates)
    .where(eq(workflowStates.workflowId, workflowIdB));
  await db.delete(workflows).where(eq(workflows.id, workflowIdA));
  await db.delete(workflows).where(eq(workflows.id, workflowIdB));
  await db.delete(entityTypes).where(eq(entityTypes.id, entityTypeId));
});

// ── HTTP fixture ──────────────────────────────────────────────────────────────

function makeApp(tenantId: string, userId: string, roles: string[]) {
  const app = new Hono<{ Variables: { auth: AuthContext } }>();
  app.use(
    "*",
    async (c: Context<{ Variables: { auth: AuthContext } }>, next: Next) => {
      c.set("auth", { tenantId, userId, roles, email: "test@example.com" });
      await next();
    },
  );
  app.put("/:id/canvas", ...canvasSaveHandler);
  return app;
}

// Build a valid canvas body using the real UUID from the DB.
// The canvas handler compares state IDs against UUID primary keys, not names.
function validCanvasBody() {
  return {
    states: [
      {
        id: openStateIdA,
        name: "open",
        label: "Open",
        sortOrder: 0,
        isTerminal: false,
      },
    ],
    transitions: [],
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("PUT /workflows/:id/canvas — cross-tenant isolation", () => {
  it("returns 404 when Tenant A sends Tenant B workflow ID", async () => {
    const app = makeApp(TENANT_A, "u-aaa", ["admin"]);

    const res = await app.request(`/${workflowIdB}/canvas`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validCanvasBody()),
    });

    expect(res.status).toBe(404);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("WORKFLOW_NOT_FOUND");
  });

  it("Tenant B workflow state is unchanged after Tenant A's failed save attempt", async () => {
    const [row] = await db
      .select({ name: workflows.name })
      .from(workflows)
      .where(eq(workflows.id, workflowIdB));
    expect(row?.name).toBe("Canvas Isolation Workflow B");
  });

  it("returns 200 when Tenant A saves its own workflow canvas", async () => {
    const app = makeApp(TENANT_A, "u-aaa", ["admin"]);

    const res = await app.request(`/${workflowIdA}/canvas`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validCanvasBody()),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown };
    expect(json.data).toBeDefined();
  });
});

describe("PUT /workflows/:id/canvas — initial state deletion guard", () => {
  it("returns 422 when the save attempts to delete the initial state", async () => {
    const app = makeApp(TENANT_A, "u-aaa", ["admin"]);

    // Send an empty states array — drops the "open" initial state
    const res = await app.request(`/${workflowIdA}/canvas`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ states: [], transitions: [] }),
    });

    expect(res.status).toBe(422);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("INVALID_OPERATION");
  });
});

describe("PUT /workflows/:id/canvas — role authorization", () => {
  it("returns 404 when a non-admin role attempts to save the canvas", async () => {
    const app = makeApp(TENANT_A, "u-agent", ["agent"]);

    const res = await app.request(`/${workflowIdA}/canvas`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validCanvasBody()),
    });

    expect(res.status).toBe(404);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe("NOT_FOUND");
  });
});

// ── Occupied step deletion guard (#1661) ──────────────────────────────────────

describe("PUT /workflows/:id/canvas — occupied step deletion guard (#1661)", () => {
  const GUARD_TENANT_A = "aaaaaaaa-1661-4000-a000-000000001661";
  const GUARD_TENANT_B = "bbbbbbbb-1661-4000-b000-000000001661";

  let guardEntityTypeId: string;
  let guardWorkflowA: string;
  let guardWorkflowB: string;
  let openAId: string;
  let reviewAId: string;
  let closedAId: string;
  let archivedStepAId: string;
  let sharedUnoccupiedAId: string;
  let closedItemId: string;

  async function saveCanvas(
    tenantId: string,
    workflowId: string,
    states: Array<{
      id: string;
      name: string;
      label: string;
      isTerminal: boolean;
      sortOrder: number;
    }>,
    transitions: Array<{
      id: string;
      fromState: string;
      toState: string;
      label: string;
      allowedRoles: string[];
      requiresComment: boolean;
      requiresFields: string[];
    }> = [],
  ): Promise<Response> {
    return makeApp(tenantId, "u-guard-admin", ["admin"]).request(
      `/${workflowId}/canvas`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ states, transitions }),
      },
    );
  }

  function baseStatesA() {
    return [
      {
        id: openAId,
        name: "open",
        label: "Open",
        isTerminal: false,
        sortOrder: 0,
      },
      {
        id: reviewAId,
        name: "review",
        label: "Review",
        isTerminal: false,
        sortOrder: 1,
      },
      {
        id: closedAId,
        name: "closed",
        label: "Closed",
        isTerminal: true,
        sortOrder: 2,
      },
      {
        id: archivedStepAId,
        name: "archived_step",
        label: "Archived Step",
        isTerminal: false,
        sortOrder: 3,
      },
      {
        id: sharedUnoccupiedAId,
        name: "shared_step",
        label: "Shared Step",
        isTerminal: false,
        sortOrder: 4,
      },
    ];
  }

  beforeAll(async () => {
    const ts = Date.now();

    await db
      .insert(tenants)
      .values([
        {
          id: GUARD_TENANT_A,
          name: "Canvas Guard A",
          slug: `canvas-guard-a-${ts}`,
        },
        {
          id: GUARD_TENANT_B,
          name: "Canvas Guard B",
          slug: `canvas-guard-b-${ts}`,
        },
      ])
      .onConflictDoNothing();

    const [etRow] = await db
      .insert(entityTypes)
      .values({
        tenantId: null,
        name: `canvas_guard_type_${ts}`,
        plural: `canvas_guard_types_${ts}`,
        allowCustomFields: false,
      })
      .returning();
    if (!etRow) throw new Error("guard entity type insert failed");
    guardEntityTypeId = etRow.id;

    const [wfA] = await db
      .insert(workflows)
      .values({
        tenantId: GUARD_TENANT_A,
        entityTypeId: guardEntityTypeId,
        name: "Canvas Guard Workflow A",
        initialState: "open",
      })
      .returning();
    const [wfB] = await db
      .insert(workflows)
      .values({
        tenantId: GUARD_TENANT_B,
        entityTypeId: guardEntityTypeId,
        name: "Canvas Guard Workflow B",
        initialState: "open",
      })
      .returning();
    if (!wfA || !wfB) throw new Error("guard workflow insert failed");
    guardWorkflowA = wfA.id;
    guardWorkflowB = wfB.id;

    const insertedA = await db
      .insert(workflowStates)
      .values([
        {
          tenantId: GUARD_TENANT_A,
          workflowId: guardWorkflowA,
          name: "open",
          label: "Open",
          isTerminal: false,
          sortOrder: 0,
        },
        {
          tenantId: GUARD_TENANT_A,
          workflowId: guardWorkflowA,
          name: "review",
          label: "Review",
          isTerminal: false,
          sortOrder: 1,
        },
        {
          tenantId: GUARD_TENANT_A,
          workflowId: guardWorkflowA,
          name: "closed",
          label: "Closed",
          isTerminal: true,
          sortOrder: 2,
        },
        {
          tenantId: GUARD_TENANT_A,
          workflowId: guardWorkflowA,
          name: "archived_step",
          label: "Archived Step",
          isTerminal: false,
          sortOrder: 3,
        },
        {
          tenantId: GUARD_TENANT_A,
          workflowId: guardWorkflowA,
          name: "shared_step",
          label: "Shared Step",
          isTerminal: false,
          sortOrder: 4,
        },
      ])
      .returning();
    const byName = new Map(insertedA.map((s) => [s.name, s.id]));
    openAId = byName.get("open") ?? "";
    reviewAId = byName.get("review") ?? "";
    closedAId = byName.get("closed") ?? "";
    archivedStepAId = byName.get("archived_step") ?? "";
    sharedUnoccupiedAId = byName.get("shared_step") ?? "";
    if (
      !openAId ||
      !reviewAId ||
      !closedAId ||
      !archivedStepAId ||
      !sharedUnoccupiedAId
    ) {
      throw new Error("guard state insert failed");
    }

    await db.insert(workflowStates).values([
      {
        tenantId: GUARD_TENANT_B,
        workflowId: guardWorkflowB,
        name: "open",
        label: "Open",
        isTerminal: false,
        sortOrder: 0,
      },
      {
        tenantId: GUARD_TENANT_B,
        workflowId: guardWorkflowB,
        name: "shared_step",
        label: "Shared Step",
        isTerminal: false,
        sortOrder: 1,
      },
    ]);

    const items = await withTenantContext(GUARD_TENANT_A, (tx) =>
      tx
        .insert(entityInstances)
        .values([
          {
            tenantId: GUARD_TENANT_A,
            entityTypeId: guardEntityTypeId,
            workflowId: guardWorkflowA,
            currentState: "review",
            fields: {},
          },
          {
            tenantId: GUARD_TENANT_A,
            entityTypeId: guardEntityTypeId,
            workflowId: guardWorkflowA,
            currentState: "closed",
            fields: {},
          },
          {
            tenantId: GUARD_TENANT_A,
            entityTypeId: guardEntityTypeId,
            workflowId: guardWorkflowA,
            currentState: "archived_step",
            fields: {},
            deletedAt: new Date(),
          },
        ])
        .returning({
          id: entityInstances.id,
          currentState: entityInstances.currentState,
        }),
    );
    const closedRow = items.find((i) => i.currentState === "closed");
    if (!closedRow) throw new Error("closed guard item insert failed");
    closedItemId = closedRow.id;

    await withTenantContext(GUARD_TENANT_B, (tx) =>
      tx.insert(entityInstances).values({
        tenantId: GUARD_TENANT_B,
        entityTypeId: guardEntityTypeId,
        workflowId: guardWorkflowB,
        currentState: "shared_step",
        fields: {},
      }),
    );
  });

  afterAll(async () => {
    await db
      .delete(entityInstances)
      .where(eq(entityInstances.entityTypeId, guardEntityTypeId));
    await db
      .delete(workflowTransitions)
      .where(eq(workflowTransitions.workflowId, guardWorkflowA));
    await db
      .delete(workflowTransitions)
      .where(eq(workflowTransitions.workflowId, guardWorkflowB));
    await db
      .delete(workflowStates)
      .where(eq(workflowStates.workflowId, guardWorkflowA));
    await db
      .delete(workflowStates)
      .where(eq(workflowStates.workflowId, guardWorkflowB));
    await db.delete(workflows).where(eq(workflows.id, guardWorkflowA));
    await db.delete(workflows).where(eq(workflows.id, guardWorkflowB));
    await db.delete(entityTypes).where(eq(entityTypes.id, guardEntityTypeId));
    await db.delete(tenants).where(eq(tenants.id, GUARD_TENANT_A));
    await db.delete(tenants).where(eq(tenants.id, GUARD_TENANT_B));
  });

  it("refuses permanently removing a step with an open work item and leaves DB unchanged", async () => {
    const res = await saveCanvas(
      GUARD_TENANT_A,
      guardWorkflowA,
      baseStatesA().filter((s) => s.id !== reviewAId),
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(
      "WORKFLOW_STATE_IN_USE",
    );

    const [stillThere] = await withTenantContext(GUARD_TENANT_A, (tx) =>
      tx
        .select({ id: workflowStates.id })
        .from(workflowStates)
        .where(eq(workflowStates.id, reviewAId))
        .limit(1),
    );
    expect(stillThere?.id).toBe(reviewAId);
  });

  it("refuses permanently removing a terminal step with a closed work item and preserves closed_at", async () => {
    const [before] = await withTenantContext(GUARD_TENANT_A, (tx) =>
      tx
        .select({ closedAt: entityInstances.closedAt })
        .from(entityInstances)
        .where(eq(entityInstances.id, closedItemId))
        .limit(1),
    );
    expect(before?.closedAt).toBeInstanceOf(Date);

    const res = await saveCanvas(
      GUARD_TENANT_A,
      guardWorkflowA,
      baseStatesA().filter((s) => s.id !== closedAId),
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(
      "WORKFLOW_STATE_IN_USE",
    );

    const [after] = await withTenantContext(GUARD_TENANT_A, (tx) =>
      tx
        .select({ closedAt: entityInstances.closedAt })
        .from(entityInstances)
        .where(eq(entityInstances.id, closedItemId))
        .limit(1),
    );
    expect(after?.closedAt).toEqual(before?.closedAt);
  });

  it("refuses permanently removing a step occupied only by a soft-deleted work item", async () => {
    const res = await saveCanvas(
      GUARD_TENANT_A,
      guardWorkflowA,
      baseStatesA().filter((s) => s.id !== archivedStepAId),
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(
      "WORKFLOW_STATE_IN_USE",
    );
  });

  it("allows deleting and re-adding the same occupied step name and updates closed_at via trigger", async () => {
    const [initial] = await withTenantContext(GUARD_TENANT_A, (tx) =>
      tx
        .select({ closedAt: entityInstances.closedAt })
        .from(entityInstances)
        .where(eq(entityInstances.id, closedItemId))
        .limit(1),
    );
    expect(initial?.closedAt).toBeInstanceOf(Date);

    // Re-add "closed" as terminal: succeeds and preserves the first close time.
    const keepTerminal = await saveCanvas(GUARD_TENANT_A, guardWorkflowA, [
      ...baseStatesA().filter((s) => s.id !== closedAId),
      {
        id: "__new_closed_1",
        name: "closed",
        label: "Closed",
        isTerminal: true,
        sortOrder: 2,
      },
    ]);
    expect(keepTerminal.status).toBe(200);
    const body1 = (await keepTerminal.json()) as {
      data: { states: Array<{ id: string; name: string }> };
    };
    const readded1 = body1.data.states.find((s) => s.name === "closed");
    if (!readded1) throw new Error("re-added terminal closed state missing");
    closedAId = readded1.id;

    const [afterTerminal] = await withTenantContext(GUARD_TENANT_A, (tx) =>
      tx
        .select({ closedAt: entityInstances.closedAt })
        .from(entityInstances)
        .where(eq(entityInstances.id, closedItemId))
        .limit(1),
    );
    expect(afterTerminal?.closedAt).toEqual(initial?.closedAt);

    // Re-add "closed" as non-terminal: succeeds and clears closed_at.
    const reopen = await saveCanvas(GUARD_TENANT_A, guardWorkflowA, [
      ...baseStatesA().filter((s) => s.id !== closedAId),
      {
        id: "__new_closed_2",
        name: "closed",
        label: "Closed Reopened",
        isTerminal: false,
        sortOrder: 2,
      },
    ]);
    expect(reopen.status).toBe(200);
    const body2 = (await reopen.json()) as {
      data: { states: Array<{ id: string; name: string }> };
    };
    const readded2 = body2.data.states.find((s) => s.name === "closed");
    if (!readded2) throw new Error("re-added reopened closed state missing");
    closedAId = readded2.id;

    const [afterReopen] = await withTenantContext(GUARD_TENANT_A, (tx) =>
      tx
        .select({ closedAt: entityInstances.closedAt })
        .from(entityInstances)
        .where(eq(entityInstances.id, closedItemId))
        .limit(1),
    );
    expect(afterReopen?.closedAt).toBeNull();
  });

  it("allows Tenant A to delete its unoccupied step even when Tenant B occupies a step with the same name", async () => {
    const res = await saveCanvas(
      GUARD_TENANT_A,
      guardWorkflowA,
      baseStatesA().filter((s) => s.id !== sharedUnoccupiedAId),
    );
    expect(res.status).toBe(200);

    const [tenantBState] = await withTenantContext(GUARD_TENANT_B, (tx) =>
      tx
        .select({ id: workflowStates.id, name: workflowStates.name })
        .from(workflowStates)
        .where(
          and(
            eq(workflowStates.workflowId, guardWorkflowB),
            eq(workflowStates.name, "shared_step"),
          ),
        )
        .limit(1),
    );
    expect(tenantBState?.name).toBe("shared_step");
  });
});
