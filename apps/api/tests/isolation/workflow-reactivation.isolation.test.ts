/**
 * #1249 / ADR-002 WE-07: switching a workflow back on is refused when no final step can be reached
 * from its starting step. Real Postgres, real rows: the check reads this tenant's steps and
 * transitions only, and runs only on the off-to-on switch.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  withTenantContext,
  tenants,
  entityTypes,
  entityFields,
  workflows,
  workflowStates,
  workflowTransitions,
} from "@platform/db";
import { createEntityType } from "@platform/entity-engine";
import {
  createWorkflow,
  addWorkflowState,
  addWorkflowTransition,
  updateWorkflow,
} from "@platform/workflow-engine";

const TENANT_A = "aaaaaaaa-1249-4000-a000-000000000001";
const TENANT_B = "bbbbbbbb-1249-4000-b000-000000000002";
const ADMIN = { userId: "u-1249-admin", isGlobalAdmin: true };

let typeIdA: string;
let typeIdB: string;
let workflowA: string;
let workflowB: string;

async function step(
  tenantId: string,
  workflowId: string,
  name: string,
  isTerminal: boolean,
): Promise<void> {
  await withTenantContext(tenantId, (tx) =>
    addWorkflowState(tx, tenantId, workflowId, ADMIN, {
      name,
      label: name,
      isTerminal,
    }),
  );
}

async function link(
  tenantId: string,
  workflowId: string,
  fromState: string,
  toState: string,
): Promise<void> {
  await withTenantContext(tenantId, (tx) =>
    addWorkflowTransition(tx, tenantId, workflowId, ADMIN, {
      fromState,
      toState,
      allowedRoles: [],
    }),
  );
}

function setActive(
  tenantId: string,
  workflowId: string,
  isActive: boolean,
): Promise<unknown> {
  return withTenantContext(tenantId, (tx) =>
    updateWorkflow(tx, tenantId, workflowId, ADMIN, { isActive }),
  );
}

beforeAll(async () => {
  for (const id of [TENANT_A, TENANT_B]) {
    await db
      .insert(tenants)
      .values({ id, name: "#1249", slug: `reactivation-${id}` })
      .onConflictDoNothing();
  }
  const suffix = Date.now();
  typeIdA = (
    await createEntityType(db, TENANT_A, {
      name: `react_a_${suffix}`,
      plural: "react_a",
      allowCustomFields: true,
    })
  ).id;
  typeIdB = (
    await createEntityType(db, TENANT_B, {
      name: `react_b_${suffix}`,
      plural: "react_b",
      allowCustomFields: true,
    })
  ).id;

  workflowA = (
    await withTenantContext(TENANT_A, (tx) =>
      createWorkflow(tx, TENANT_A, ADMIN.userId, {
        entityTypeId: typeIdA,
        name: "Reactivation A",
        initialState: "open",
      }),
    )
  ).id;
  workflowB = (
    await withTenantContext(TENANT_B, (tx) =>
      createWorkflow(tx, TENANT_B, ADMIN.userId, {
        entityTypeId: typeIdB,
        name: "Reactivation B",
        initialState: "open",
      }),
    )
  ).id;

  // Tenant A: open, review and a final step, but the only transitions are a loop between the
  // first two. Tenant B uses the very same step names and does reach its final step.
  for (const [tenantId, workflowId] of [
    [TENANT_A, workflowA],
    [TENANT_B, workflowB],
  ] as const) {
    await step(tenantId, workflowId, "open", false);
    await step(tenantId, workflowId, "review", false);
    await step(tenantId, workflowId, "done", true);
  }
  await link(TENANT_A, workflowA, "open", "review");
  await link(TENANT_A, workflowA, "review", "open");
  await link(TENANT_B, workflowB, "open", "review");
  await link(TENANT_B, workflowB, "review", "done");
});

afterAll(async () => {
  for (const id of [TENANT_A, TENANT_B]) {
    await db
      .delete(workflowTransitions)
      .where(eq(workflowTransitions.tenantId, id));
    await db.delete(workflowStates).where(eq(workflowStates.tenantId, id));
    await db.delete(workflows).where(eq(workflows.tenantId, id));
  }
  for (const id of [typeIdA, typeIdB]) {
    await db.delete(entityFields).where(eq(entityFields.entityTypeId, id));
    await db.delete(entityTypes).where(eq(entityTypes.id, id));
  }
  for (const id of [TENANT_A, TENANT_B]) {
    await db.delete(tenants).where(eq(tenants.id, id));
  }
});

describe("updateWorkflow — re-activation needs a path to a final step (#1249)", () => {
  it("switching a workflow off is never checked", async () => {
    await setActive(TENANT_A, workflowA, false);
    const [row] = await db
      .select({ isActive: workflows.isActive })
      .from(workflows)
      .where(eq(workflows.id, workflowA));
    expect(row?.isActive).toBe(false);
  });

  it("refuses to switch a workflow back on when its steps only loop", async () => {
    await expect(setActive(TENANT_A, workflowA, true)).rejects.toMatchObject({
      code: "WORKFLOW_NO_TERMINAL_PATH",
    });
    const [row] = await db
      .select({ isActive: workflows.isActive })
      .from(workflows)
      .where(eq(workflows.id, workflowA));
    expect(row?.isActive).toBe(false);
  });

  it("is not satisfied by another tenant's workflow that has the same step names", async () => {
    // Tenant B's workflow does reach "done"; tenant A's still must not.
    await setActive(TENANT_B, workflowB, false);
    await expect(setActive(TENANT_A, workflowA, true)).rejects.toMatchObject({
      code: "WORKFLOW_NO_TERMINAL_PATH",
    });
    await setActive(TENANT_B, workflowB, true);
  });

  it("switches back on once a transition reaches the final step", async () => {
    await link(TENANT_A, workflowA, "review", "done");
    await setActive(TENANT_A, workflowA, true);
    const [row] = await db
      .select({ isActive: workflows.isActive })
      .from(workflows)
      .where(eq(workflows.id, workflowA));
    expect(row?.isActive).toBe(true);
  });

  it("does not check a workflow that is already on", async () => {
    await expect(setActive(TENANT_B, workflowB, true)).resolves.toBeDefined();
  });
});
