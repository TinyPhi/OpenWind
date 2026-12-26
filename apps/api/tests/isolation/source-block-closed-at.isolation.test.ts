/**
 * Isolation tests for migration 0192 (docs/specs/integration-contract.md T3 PR A; C1, R2, R15, V3):
 * the source-block columns on entity_instances, closed_at kept by trigger on every state write, and
 * the partial unique index that allows at most one open, not deleted, work item per
 * (tenant, workflow, source_system, external_ref). Real Postgres, every write through
 * withTenantContext, so app_user and RLS apply (not mocked).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  tenants,
  entityInstances,
  workflowStates,
  withTenantContext,
} from "@platform/db";
import {
  createEntityType,
  createEntity,
  bulkSetState,
  restoreEntity,
} from "@platform/entity-engine";
import {
  createWorkflow,
  addWorkflowState,
  addWorkflowTransition,
  updateWorkflowState,
  executeTransition,
  WorkflowError,
} from "@platform/workflow-engine";

const TENANT = "aaaaaaaa-0192-4000-a000-000000000192";
const OTHER_TENANT = "bbbbbbbb-0192-4000-b000-000000000192";
const caller = { userId: "source-block-admin", isGlobalAdmin: true };
const REF = "PO/42 %é"; // `/`, `%`, a space and a non-ASCII character, matched exactly (R5)

interface Wf {
  workflowId: string;
  entityTypeId: string;
  closedStateId: string;
  toClosed: string;
  reopen: string;
}

let wf: Wf;
let secondWf: Wf;
let otherTenantWf: Wf;

async function setUpWorkflow(tenantId: string, label: string): Promise<Wf> {
  const entityType = await createEntityType(db, null, {
    name: `source_block_${label}_${Date.now()}`,
    plural: `source_block_${label}s`,
    allowCustomFields: true,
  });
  const workflow = await createWorkflow(db, tenantId, caller.userId, {
    entityTypeId: entityType.id,
    name: `source_block_${label}_${Date.now()}`,
    initialState: "open",
  });
  await addWorkflowState(db, tenantId, workflow.id, caller, {
    name: "open",
    label: "Open",
    isTerminal: false,
    sortOrder: 0,
  });
  const closed = await addWorkflowState(db, tenantId, workflow.id, caller, {
    name: "closed",
    label: "Closed",
    isTerminal: true,
    sortOrder: 1,
  });
  // A second final step, so turning "closed" non-terminal still leaves the workflow a way to finish.
  await addWorkflowState(db, tenantId, workflow.id, caller, {
    name: "cancelled",
    label: "Cancelled",
    isTerminal: true,
    sortOrder: 2,
  });
  const toClosed = await addWorkflowTransition(
    db,
    tenantId,
    workflow.id,
    caller,
    { fromState: "open", toState: "closed" },
  );
  await addWorkflowTransition(db, tenantId, workflow.id, caller, {
    fromState: "open",
    toState: "cancelled",
  });
  const reopen = await addWorkflowTransition(
    db,
    tenantId,
    workflow.id,
    caller,
    { fromState: "closed", toState: "open" },
  );
  return {
    workflowId: workflow.id,
    entityTypeId: entityType.id,
    closedStateId: closed.id,
    toClosed: toClosed.id,
    reopen: reopen.id,
  };
}

async function workItem(
  tenantId: string,
  w: Wf,
  source: { system: string; ref: string } | null,
  currentState = "open",
): Promise<string> {
  return withTenantContext(tenantId, async (tx) => {
    const created = await createEntity(tx, tenantId, {
      entityTypeId: w.entityTypeId,
      fields: {},
      createdBy: caller.userId,
      workflowId: w.workflowId,
      currentState,
    });
    if (source) {
      // PR B writes the block on create; until then it is set directly, as the columns allow.
      await tx
        .update(entityInstances)
        .set({
          sourceSystem: source.system,
          externalRef: source.ref,
          sourceVersion: "v1",
          sourceRevision: 1,
        })
        .where(eq(entityInstances.id, created.id));
    }
    return created.id;
  });
}

async function row(
  tenantId: string,
  id: string,
): Promise<typeof entityInstances.$inferSelect | undefined> {
  return withTenantContext(tenantId, async (tx) => {
    const [r] = await tx
      .select()
      .from(entityInstances)
      .where(eq(entityInstances.id, id));
    return r;
  });
}

async function transition(
  tenantId: string,
  instanceId: string,
  transitionId: string,
): Promise<void> {
  await withTenantContext(tenantId, (tx) =>
    executeTransition(tx, tenantId, {
      instanceId,
      transitionId,
      actorId: caller.userId,
      actorRoles: ["admin"],
    }),
  );
}

// The canvas save (routes/workflows/canvas.ts) and module seeds delete a step row and insert a new
// one; this does the same in one transaction, re-adding the "closed" step with the given is_terminal.
async function reAddClosedStep(w: Wf, isTerminal: boolean): Promise<void> {
  await withTenantContext(TENANT, async (tx) => {
    await tx
      .delete(workflowStates)
      .where(
        and(
          eq(workflowStates.tenantId, TENANT),
          eq(workflowStates.workflowId, w.workflowId),
          eq(workflowStates.name, "closed"),
        ),
      );
    await tx.insert(workflowStates).values({
      tenantId: TENANT,
      workflowId: w.workflowId,
      name: "closed",
      label: "Closed",
      isTerminal,
      sortOrder: 1,
    });
  });
}

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (err) {
    if (err instanceof WorkflowError) return err.code;
    // Drizzle wraps the postgres-js error in .cause; a raw one carries .code itself.
    const pg =
      err instanceof Error && err.cause instanceof Error ? err.cause : err;
    if (pg instanceof Error && "code" in pg) return String(pg.code);
    throw err;
  }
}

beforeAll(async () => {
  await db.insert(tenants).values([
    { id: TENANT, name: "Source block A", slug: `source-block-a-${TENANT}` },
    {
      id: OTHER_TENANT,
      name: "Source block B",
      slug: `source-block-b-${OTHER_TENANT}`,
    },
  ]);
  wf = await setUpWorkflow(TENANT, "a");
  secondWf = await setUpWorkflow(TENANT, "a2");
  otherTenantWf = await setUpWorkflow(OTHER_TENANT, "b");
});

afterAll(async () => {
  await db.delete(tenants).where(inArray(tenants.id, [TENANT, OTHER_TENANT]));
});

describe("closed_at follows the state on every write (migration 0192)", () => {
  it("is empty while open, set by a transition into a final step, cleared by one out of it", async () => {
    const id = await workItem(TENANT, wf, null);
    expect((await row(TENANT, id))?.closedAt).toBeNull();

    await transition(TENANT, id, wf.toClosed);
    const closedAt = (await row(TENANT, id))?.closedAt;
    expect(closedAt).toBeInstanceOf(Date);

    await transition(TENANT, id, wf.reopen);
    expect((await row(TENANT, id))?.closedAt).toBeNull();
  });

  it("is set when a work item is created in a final step", async () => {
    const id = await workItem(TENANT, wf, null, "closed");
    expect((await row(TENANT, id))?.closedAt).toBeInstanceOf(Date);
  });

  it("is set and cleared by the bulk state route's engine call", async () => {
    const id = await workItem(TENANT, wf, null);
    await withTenantContext(TENANT, (tx) =>
      bulkSetState(tx, TENANT, [{ id, state: "closed" }], caller.userId),
    );
    expect((await row(TENANT, id))?.closedAt).toBeInstanceOf(Date);
    await withTenantContext(TENANT, (tx) =>
      bulkSetState(tx, TENANT, [{ id, state: "open" }], caller.userId),
    );
    expect((await row(TENANT, id))?.closedAt).toBeNull();
  });

  it("cannot be written directly: the trigger recomputes it from the state", async () => {
    const id = await workItem(TENANT, wf, null);
    await withTenantContext(TENANT, (tx) =>
      tx
        .update(entityInstances)
        .set({ closedAt: new Date() })
        .where(eq(entityInstances.id, id)),
    );
    expect((await row(TENANT, id))?.closedAt).toBeNull();
  });

  it("follows a step's is_terminal change, both ways", async () => {
    const local = await setUpWorkflow(TENANT, "toggle");
    const id = await workItem(TENANT, local, null, "closed");
    expect((await row(TENANT, id))?.closedAt).toBeInstanceOf(Date);

    await withTenantContext(TENANT, (tx) =>
      updateWorkflowState(
        tx,
        TENANT,
        local.workflowId,
        local.closedStateId,
        caller,
        { isTerminal: false },
      ),
    );
    expect((await row(TENANT, id))?.closedAt).toBeNull();

    await withTenantContext(TENANT, (tx) =>
      updateWorkflowState(
        tx,
        TENANT,
        local.workflowId,
        local.closedStateId,
        caller,
        { isTerminal: true },
      ),
    );
    expect((await row(TENANT, id))?.closedAt).toBeInstanceOf(Date);
  });
});

describe("closed_at follows a step deleted and re-added (canvas save, module seeds)", () => {
  it("reopens the items when the step comes back non-final, and closes them when it comes back final", async () => {
    const local = await setUpWorkflow(TENANT, "readd");
    const id = await workItem(TENANT, local, null, "closed");
    const firstClose = (await row(TENANT, id))?.closedAt;
    expect(firstClose).toBeInstanceOf(Date);

    await reAddClosedStep(local, false);
    expect((await row(TENANT, id))?.closedAt).toBeNull();

    await reAddClosedStep(local, true);
    expect((await row(TENANT, id))?.closedAt).toBeInstanceOf(Date);
  });

  it("keeps the first close time when a final step is re-added final", async () => {
    const local = await setUpWorkflow(TENANT, "readd-keep");
    const id = await workItem(TENANT, local, null, "closed");
    const firstClose = (await row(TENANT, id))?.closedAt;

    await reAddClosedStep(local, true);
    expect((await row(TENANT, id))?.closedAt).toEqual(firstClose);
  });

  it("refuses re-adding a final step as non-final when that gives a source pair a second open item", async () => {
    const local = await setUpWorkflow(TENANT, "readd-pair");
    const pair = { system: "svc-readd", ref: REF };
    const closed = await workItem(TENANT, local, pair, "closed");
    await workItem(TENANT, local, pair);

    expect(await codeOf(reAddClosedStep(local, false))).toBe("23505");
    expect((await row(TENANT, closed))?.closedAt).toBeInstanceOf(Date);

    // Re-added final, the closed item stays closed, so the same save succeeds.
    await expect(reAddClosedStep(local, true)).resolves.toBeUndefined();
    expect((await row(TENANT, closed))?.closedAt).toBeInstanceOf(Date);
  });
});

describe("one open work item per source pair (V3, R2)", () => {
  it("refuses a second open work item for the same pair, and allows the pair elsewhere", async () => {
    const pair = { system: "svc-unique", ref: REF };
    await workItem(TENANT, wf, pair);

    expect(await codeOf(workItem(TENANT, wf, pair))).toBe("23505");

    // Another source, another workflow, another tenant: each holds its own open item.
    await expect(
      workItem(TENANT, wf, { system: "svc-other", ref: REF }),
    ).resolves.toBeTypeOf("string");
    await expect(workItem(TENANT, secondWf, pair)).resolves.toBeTypeOf(
      "string",
    );
    await expect(
      workItem(OTHER_TENANT, otherTenantWf, pair),
    ).resolves.toBeTypeOf("string");
  });

  it("frees the pair once the open item closes or is soft-deleted", async () => {
    const pair = { system: "svc-reuse", ref: REF };
    const first = await workItem(TENANT, wf, pair);
    await transition(TENANT, first, wf.toClosed);
    const second = await workItem(TENANT, wf, pair);

    await withTenantContext(TENANT, (tx) =>
      tx
        .update(entityInstances)
        .set({ deletedAt: new Date() })
        .where(eq(entityInstances.id, second)),
    );
    await expect(workItem(TENANT, wf, pair)).resolves.toBeTypeOf("string");
  });

  it("refuses a reopening transition with SOURCE_REF_OPEN, and changes nothing", async () => {
    const pair = { system: "svc-reopen", ref: REF };
    const first = await workItem(TENANT, wf, pair);
    await transition(TENANT, first, wf.toClosed);
    await workItem(TENANT, wf, pair);

    expect(await codeOf(transition(TENANT, first, wf.reopen))).toBe(
      "SOURCE_REF_OPEN",
    );
    const after = await row(TENANT, first);
    expect(after?.currentState).toBe("closed");
    expect(after?.closedAt).toBeInstanceOf(Date);
  });

  it("refuses a step edit that would reopen a second item for a pair with SOURCE_REF_OPEN", async () => {
    const local = await setUpWorkflow(TENANT, "reopen-step");
    const pair = { system: "svc-step", ref: REF };
    const closed = await workItem(TENANT, local, pair, "closed");
    await workItem(TENANT, local, pair);

    expect(
      await codeOf(
        withTenantContext(TENANT, (tx) =>
          updateWorkflowState(
            tx,
            TENANT,
            local.workflowId,
            local.closedStateId,
            caller,
            { isTerminal: false },
          ),
        ),
      ),
    ).toBe("SOURCE_REF_OPEN");
    expect((await row(TENANT, closed))?.closedAt).toBeInstanceOf(Date);
  });
});

describe("other state writes that can reopen a pair", () => {
  it("refuses a whole bulk state move when one item in it would reopen a pair, and moves none", async () => {
    const pair = { system: "svc-bulk", ref: REF };
    const colliding = await workItem(TENANT, wf, pair, "closed");
    await workItem(TENANT, wf, pair);
    const bystander = await workItem(TENANT, wf, null, "closed");

    expect(
      await codeOf(
        withTenantContext(TENANT, (tx) =>
          bulkSetState(
            tx,
            TENANT,
            [
              { id: bystander, state: "open" },
              { id: colliding, state: "open" },
            ],
            caller.userId,
          ),
        ),
      ),
    ).toBe("23505");
    expect((await row(TENANT, colliding))?.currentState).toBe("closed");
    expect((await row(TENANT, bystander))?.currentState).toBe("closed");
  });

  it("refuses restoring an archived open item whose pair has another open item, and leaves it archived", async () => {
    const pair = { system: "svc-restore", ref: REF };
    const archived = await workItem(TENANT, wf, pair);
    await withTenantContext(TENANT, (tx) =>
      tx
        .update(entityInstances)
        .set({ deletedAt: new Date() })
        .where(eq(entityInstances.id, archived)),
    );
    await workItem(TENANT, wf, pair);

    expect(
      await codeOf(
        withTenantContext(TENANT, (tx) => restoreEntity(tx, TENANT, archived)),
      ),
    ).toBe("23505");
    expect((await row(TENANT, archived))?.deletedAt).toBeInstanceOf(Date);
  });
});

describe("tenant isolation of the new columns (R15)", () => {
  it("tenant B neither reads nor changes tenant A's source block", async () => {
    const id = await workItem(TENANT, wf, { system: "svc-rls", ref: REF });

    expect(await row(OTHER_TENANT, id)).toBeUndefined();
    const changed = await withTenantContext(OTHER_TENANT, (tx) =>
      tx
        .update(entityInstances)
        .set({ sourceVersion: "tampered", closedAt: null })
        .where(eq(entityInstances.id, id))
        .returning({ id: entityInstances.id }),
    );
    expect(changed).toHaveLength(0);
    expect((await row(TENANT, id))?.sourceVersion).toBe("v1");
  });

  it("refuses a partial or oversized source block (CHECK)", async () => {
    const id = await workItem(TENANT, wf, null);
    const attempt = (set: Partial<typeof entityInstances.$inferInsert>) =>
      codeOf(
        withTenantContext(TENANT, (tx) =>
          tx.update(entityInstances).set(set).where(eq(entityInstances.id, id)),
        ),
      );
    expect(await attempt({ sourceSystem: "svc", externalRef: REF })).toBe(
      "23514",
    );
    expect(
      await attempt({
        sourceSystem: "svc",
        externalRef: "x".repeat(257),
        sourceVersion: "v1",
        sourceRevision: 1,
      }),
    ).toBe("23514");
    expect(
      await attempt({
        sourceSystem: "svc",
        externalRef: REF,
        sourceVersion: "v1",
        sourceRevision: 1,
        sourceUrl: "http://example.test/record",
      }),
    ).toBe("23514");
  });
});
