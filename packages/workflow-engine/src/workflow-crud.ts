import { eq, and, or, isNull, asc, inArray, count, sql } from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import {
  isOpenSourceRefViolation,
  workflows,
  workflowStates,
  workflowTransitions,
  entityInstances,
} from "@platform/db";
import { logger } from "@platform/logger";
import { WorkflowError } from "./errors.js";
import {
  findServicePermittedInvalid,
  findServicePermittedTerminal,
  throwServicePermittedDeciding,
  throwServicePermittedTerminal,
  type ServicePermittedCandidate,
} from "./service-permitted.js";
import {
  isTransitionDeciding,
  type TransitionOutcome,
} from "./transition-outcome.js";
import { hasReachableTerminal } from "./graph.js";
import { collectRuleStates } from "./condition-evaluator.js";
import { isWorkflowAdmin, isWorkflowAdminListEditor } from "./authorization.js";
import type {
  WorkflowDefinition,
  WorkflowFull,
  WorkflowState,
  WorkflowTransition,
  CreateWorkflowInput,
  UpdateWorkflowInput,
  CreateWorkflowStateInput,
  UpdateWorkflowStateInput,
  CreateWorkflowTransitionInput,
  UpdateWorkflowTransitionInput,
  TransitionConditionTree,
  WorkflowCaller,
} from "./types.js";

// ── Row mappers ───────────────────────────────────────────────────────────────

function rowToWorkflow(r: typeof workflows.$inferSelect): WorkflowDefinition {
  return {
    id: r.id,
    tenantId: r.tenantId ?? null,
    entityTypeId: r.entityTypeId,
    name: r.name,
    initialState: r.initialState,
    isActive: r.isActive,
    createdBy: r.createdBy ?? null,
    assignedTo: (r.assignedTo as string[] | null) ?? [],
    maxChildDepth: r.maxChildDepth,
    maxChildrenPerParent: r.maxChildrenPerParent,
    allowAutoGrantOnMention: r.allowAutoGrantOnMention,
    allowStateOverride: r.allowStateOverride,
    copiedFields: r.copiedFields,
    createdAt: r.createdAt,
  };
}

function rowToState(r: typeof workflowStates.$inferSelect): WorkflowState {
  return {
    id: r.id,
    workflowId: r.workflowId,
    name: r.name,
    label: r.label,
    color: r.color ?? null,
    isTerminal: r.isTerminal,
    slaHours: r.slaHours ?? null,
    sortOrder: r.sortOrder,
  };
}

function rowToTransition(
  r: typeof workflowTransitions.$inferSelect,
  terminalStates: ReadonlySet<string>,
): WorkflowTransition {
  const outcome = (r.outcome as TransitionOutcome | null) ?? null;
  return {
    id: r.id,
    workflowId: r.workflowId,
    fromState: r.fromState,
    toState: r.toState,
    label: r.label ?? null,
    allowedRoles: r.allowedRoles,
    conditions: (r.conditions as TransitionConditionTree | null) ?? null,
    requiresComment: r.requiresComment,
    requiresFields: r.requiresFields,
    servicePermitted: r.servicePermitted,
    outcome,
    deciding: isTransitionDeciding(outcome, terminalStates.has(r.toState)),
    servicePermittedClearedAt: r.servicePermittedClearedAt ?? null,
    servicePermittedClearedBy: r.servicePermittedClearedBy ?? null,
    sortOrder: r.sortOrder,
  };
}

async function loadTerminalStates(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
): Promise<Set<string>> {
  const rows = await db
    .select({ name: workflowStates.name })
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
        eq(workflowStates.isTerminal, true),
      ),
    );
  return new Set(rows.map((r) => r.name));
}

// ── Workflow visibility predicate ─────────────────────────────────────────────
// Tenants can read system workflows (tenantId = null) and their own.
// Writes (create/delete states/transitions) are restricted to tenant-owned rows.

function visibleTo(tenantId: string): ReturnType<typeof or> {
  return or(isNull(workflows.tenantId), eq(workflows.tenantId, tenantId));
}

// ── Workflow CRUD ─────────────────────────────────────────────────────────────

export async function createWorkflow(
  db: DbOrTx,
  tenantId: string,
  createdBy: string,
  input: CreateWorkflowInput,
): Promise<WorkflowDefinition> {
  // ON CONFLICT DO NOTHING (not a pre-check SELECT) — atomic against the
  // workflows_tenant_entity_type_unique constraint, no TOCTOU race under
  // concurrent creation. Matches the pattern in tenant-lifecycle.ts's
  // provisionTenant slug race. See issue #168 / ADR-006 Known gap #3.
  const [row] = await db
    .insert(workflows)
    .values({
      tenantId,
      entityTypeId: input.entityTypeId,
      name: input.name,
      initialState: input.initialState,
      createdBy,
      assignedTo: [createdBy],
    })
    .onConflictDoNothing()
    .returning();

  if (!row) {
    throw new WorkflowError("ENTITY_TYPE_ALREADY_GOVERNED", {
      entityTypeId: input.entityTypeId,
    });
  }

  logger.info({ tenantId, workflowId: row.id, createdBy }, "Workflow created");
  return rowToWorkflow(row);
}

// Resolves the workflow that owns a given entity type — used to authorize
// field mutations (apps/api/src/routes/entity-types/fields/*), which live on
// the entity type but should follow the same per-workflow admin model.
export async function getWorkflowByEntityTypeId(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
): Promise<WorkflowDefinition | null> {
  // workflows_tenant_entity_type_unique (migration 0036) prevents more than
  // one row matching this filter going forward, but ORDER BY keeps this
  // deterministic rather than relying on that constraint alone (issue #168).
  const [row] = await db
    .select()
    .from(workflows)
    .where(
      and(
        eq(workflows.entityTypeId, entityTypeId),
        eq(workflows.tenantId, tenantId),
      ),
    )
    .orderBy(asc(workflows.createdAt))
    .limit(1);
  return row ? rowToWorkflow(row) : null;
}

// Deliberately not ownership-filtered: viewing a workflow's structure
// (states/transitions/createdBy/assignedTo — no secrets) is needed by any
// tenant member working with its records, e.g. a ticket assignee viewing
// their record's state options, not just the workflow's admins. Per-workflow
// ownership is enforced on the *mutation* routes (assertWorkflowOwned,
// updateWorkflow, deleteWorkflow, canvas.ts) and, for the admin-only settings
// page specifically, client-side in admin-ui using the createdBy/assignedTo
// this call returns. `caller` is accepted for API-shape consistency with the
// other workflow-crud functions but unused here — every tenant member reads
// the same data regardless of role.
export async function getWorkflow(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  _caller: WorkflowCaller,
): Promise<WorkflowFull> {
  const [row] = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), visibleTo(tenantId)))
    .limit(1);

  if (!row) throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });

  const [states, transitions] = await Promise.all([
    db
      .select()
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.workflowId, workflowId),
          eq(workflowStates.tenantId, tenantId),
        ),
      )
      .orderBy(asc(workflowStates.sortOrder), asc(workflowStates.id)),
    db
      .select()
      .from(workflowTransitions)
      .where(
        and(
          eq(workflowTransitions.workflowId, workflowId),
          eq(workflowTransitions.tenantId, tenantId),
        ),
      )
      .orderBy(asc(workflowTransitions.sortOrder)),
  ]);

  const mappedStates = states.map(rowToState);
  const terminalStates = new Set(
    mappedStates.filter((s) => s.isTerminal).map((s) => s.name),
  );
  return {
    ...rowToWorkflow(row),
    states: mappedStates,
    transitions: transitions.map((t) => rowToTransition(t, terminalStates)),
  };
}

// Lightweight variant for callers that only need id/name/entityTypeId (e.g. slug
// resolution) — skips the states/transitions/record-count joins list() does.
//
// Listing (with or without entityTypeId) is tenant-wide for every authenticated
// member — any tenant user can see every workflow that exists. Ownership
// (createdBy/assignedTo[]) gates *mutating* a workflow's settings
// (assertWorkflowOwned / updateWorkflow / deleteWorkflow), not listing it.
//
// This is a deliberate, signed-off widening of the bare/unscoped call beyond
// what docs/specs/workflow-open-ticket-creation.md originally scoped (that
// spec's §C/R1 said the unscoped management-list call would stay
// ownership-filtered) — the records page's "discover any workflow in the
// tenant, not just ones you own" feature for general users needs exactly
// this tenant-wide bare-call behavior. See that spec's amendment note.
export async function listWorkflowsSummary(
  db: DbOrTx,
  tenantId: string,
  // Accepted for API-shape consistency with other workflow-crud functions —
  // listing is tenant-wide for every caller, see the comment above.
  _caller: WorkflowCaller,
  entityTypeId?: string,
  activeOnly?: boolean,
  limit = 500,
  offset = 0,
): Promise<WorkflowDefinition[]> {
  const visibility = visibleTo(tenantId);

  const baseFilter = entityTypeId
    ? and(eq(workflows.entityTypeId, entityTypeId), visibility)
    : visibility;
  const filter = activeOnly
    ? and(baseFilter, eq(workflows.isActive, true))
    : baseFilter;

  const rows = await db
    .select()
    .from(workflows)
    .where(filter)
    .orderBy(asc(workflows.createdAt))
    .limit(limit)
    .offset(offset);

  return rows.map(rowToWorkflow);
}

// Tenant-wide id/name pairs, deliberately NOT ownership-filtered — used only
// to resolve a human-readable URL slug to a workflow id before the real
// per-workflow authorization check (getWorkflow) runs. Knowing a workflow's
// name/id within your own tenant isn't a new disclosure: listWorkflows was
// unfiltered for every tenant member before the ownership model existed, and
// the detail fetch that follows still enforces the real access check.
export async function listWorkflowSlugs(
  db: DbOrTx,
  tenantId: string,
): Promise<{ id: string; name: string }[]> {
  return db
    .select({ id: workflows.id, name: workflows.name })
    .from(workflows)
    .where(visibleTo(tenantId));
}

export async function listWorkflows(
  db: DbOrTx,
  tenantId: string,
  // Accepted for API-shape consistency with other workflow-crud functions —
  // listing is tenant-wide for every caller, see listWorkflowsSummary's comment.
  _caller: WorkflowCaller,
  entityTypeId?: string,
  activeOnly?: boolean,
  limit = 500,
  offset = 0,
): Promise<WorkflowFull[]> {
  const visibility = visibleTo(tenantId);

  const baseFilter = entityTypeId
    ? and(eq(workflows.entityTypeId, entityTypeId), visibility)
    : visibility;
  const filter = activeOnly
    ? and(baseFilter, eq(workflows.isActive, true))
    : baseFilter;

  const rows = await db
    .select()
    .from(workflows)
    .where(filter)
    .orderBy(asc(workflows.createdAt))
    .limit(limit)
    .offset(offset);

  if (rows.length === 0) return [];

  const workflowIds = rows.map((r) => r.id);

  const [allStates, allTransitions, recordCounts] = await Promise.all([
    db
      .select()
      .from(workflowStates)
      .where(
        and(
          inArray(workflowStates.workflowId, workflowIds),
          eq(workflowStates.tenantId, tenantId),
        ),
      )
      .orderBy(asc(workflowStates.sortOrder), asc(workflowStates.id)),
    db
      .select()
      .from(workflowTransitions)
      .where(
        and(
          inArray(workflowTransitions.workflowId, workflowIds),
          eq(workflowTransitions.tenantId, tenantId),
        ),
      )
      .orderBy(asc(workflowTransitions.sortOrder)),
    db
      .select({ workflowId: entityInstances.workflowId, total: count() })
      .from(entityInstances)
      .where(
        and(
          inArray(entityInstances.workflowId, workflowIds),
          eq(entityInstances.tenantId, tenantId),
        ),
      )
      .groupBy(entityInstances.workflowId),
  ]);

  const countByWorkflow = new Map(
    recordCounts.map((r) => [r.workflowId, r.total]),
  );

  const statesByWorkflow = new Map<string, WorkflowState[]>();
  for (const s of allStates) {
    const mapped = rowToState(s);
    if (!statesByWorkflow.has(mapped.workflowId)) {
      statesByWorkflow.set(mapped.workflowId, []);
    }
    statesByWorkflow.get(mapped.workflowId)?.push(mapped);
  }

  const terminalByWorkflow = new Map<string, Set<string>>();
  for (const s of allStates) {
    if (!s.isTerminal) continue;
    let set = terminalByWorkflow.get(s.workflowId);
    if (!set) {
      set = new Set<string>();
      terminalByWorkflow.set(s.workflowId, set);
    }
    set.add(s.name);
  }

  const transitionsByWorkflow = new Map<string, WorkflowTransition[]>();
  for (const t of allTransitions) {
    const mapped = rowToTransition(
      t,
      terminalByWorkflow.get(t.workflowId) ?? new Set<string>(),
    );
    if (!transitionsByWorkflow.has(mapped.workflowId)) {
      transitionsByWorkflow.set(mapped.workflowId, []);
    }
    transitionsByWorkflow.get(mapped.workflowId)?.push(mapped);
  }

  return rows.map((row) => ({
    ...rowToWorkflow(row),
    recordCount: countByWorkflow.get(row.id) ?? 0,
    states: statesByWorkflow.get(row.id) ?? [],
    transitions: transitionsByWorkflow.get(row.id) ?? [],
  }));
}

export async function updateWorkflow(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  caller: WorkflowCaller,
  input: UpdateWorkflowInput,
): Promise<WorkflowDefinition> {
  const [row] = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), visibleTo(tenantId)))
    .limit(1);

  if (row === undefined)
    throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
  if (row.tenantId === null)
    throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
  if (
    !caller.isGlobalAdmin &&
    !isWorkflowAdmin(caller.userId, {
      createdBy: row.createdBy ?? null,
      assignedTo: row.assignedTo ?? [],
    })
  ) {
    throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
  }

  if (
    input.assignedTo !== undefined &&
    !caller.isGlobalAdmin &&
    !isWorkflowAdminListEditor(caller.userId, row)
  ) {
    throw new WorkflowError("WORKFLOW_ADMIN_LIST_FORBIDDEN", { workflowId });
  }
  if (
    input.assignedTo !== undefined &&
    !caller.isGlobalAdmin &&
    row.createdBy &&
    !input.assignedTo.includes(row.createdBy)
  ) {
    throw new WorkflowError("WORKFLOW_ADMIN_REMOVE_CREATOR_FORBIDDEN", {
      workflowId,
    });
  }

  if (input.initialState !== undefined) {
    // Must name a real, non-terminal state on this workflow — otherwise every
    // new entity instance starts on a currentState no transition's fromState
    // ever matches, leaving it permanently stuck (see issue found on the
    // Tender1 workflow: initialState was left pointing at a state name that
    // was never actually created).
    const [target] = await db
      .select({ isTerminal: workflowStates.isTerminal })
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.workflowId, workflowId),
          eq(workflowStates.tenantId, tenantId),
          eq(workflowStates.name, input.initialState),
        ),
      )
      .limit(1);
    if (!target || target.isTerminal)
      throw new WorkflowError("WORKFLOW_INITIAL_STATE_INVALID", {
        initialState: input.initialState,
      });
  }

  // Switching a workflow back on is the one moment worth checking that its records can still
  // finish. New workflows are created active, so this does not run on every edit or every record
  // (#1249).
  if (input.isActive === true && !row.isActive) {
    await assertTerminalReachable(
      db,
      tenantId,
      workflowId,
      input.initialState ?? row.initialState,
    );
  }

  const updates: Partial<typeof workflows.$inferInsert> = {};
  if (input.isActive !== undefined) updates.isActive = input.isActive;
  if (input.assignedTo !== undefined) updates.assignedTo = input.assignedTo;
  if (input.maxChildDepth !== undefined)
    updates.maxChildDepth = input.maxChildDepth ?? 1;
  if (input.maxChildrenPerParent !== undefined)
    updates.maxChildrenPerParent = input.maxChildrenPerParent ?? 10;
  if (input.initialState !== undefined)
    updates.initialState = input.initialState;
  if (input.allowAutoGrantOnMention !== undefined)
    updates.allowAutoGrantOnMention = input.allowAutoGrantOnMention;
  if (input.allowStateOverride !== undefined)
    updates.allowStateOverride = input.allowStateOverride;
  if (input.copiedFields !== undefined)
    updates.copiedFields = input.copiedFields;

  if (Object.keys(updates).length === 0) {
    const [current] = await db
      .select()
      .from(workflows)
      .where(
        and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)),
      )
      .limit(1);
    if (!current) throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
    return rowToWorkflow(current);
  }

  const [updated] = await db
    .update(workflows)
    .set(updates)
    .where(and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)))
    .returning();

  if (!updated) throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });

  logger.info(
    { tenantId, workflowId, isActive: updated.isActive },
    "Workflow updated",
  );
  return rowToWorkflow(updated);
}

async function assertTerminalReachable(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  initialState: string,
): Promise<void> {
  const states = await db
    .select({
      name: workflowStates.name,
      isTerminal: workflowStates.isTerminal,
    })
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
      ),
    );
  const transitions = await db
    .select({
      fromState: workflowTransitions.fromState,
      toState: workflowTransitions.toState,
    })
    .from(workflowTransitions)
    .where(
      and(
        eq(workflowTransitions.workflowId, workflowId),
        eq(workflowTransitions.tenantId, tenantId),
      ),
    );
  if (!hasReachableTerminal(initialState, states, transitions)) {
    throw new WorkflowError("WORKFLOW_NO_TERMINAL_PATH", {
      workflowId,
      initialState,
    });
  }
}

export async function deleteWorkflow(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  caller: WorkflowCaller,
): Promise<void> {
  const [row] = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), visibleTo(tenantId)))
    .limit(1);

  // Not found, or is a system workflow (tenant_id = null — read-only)
  if (row === undefined)
    throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
  if (row.tenantId === null)
    throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
  if (!caller.isGlobalAdmin && !isWorkflowAdminListEditor(caller.userId, row)) {
    throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
  }

  // Block deletion if any entity instances are still attached to this workflow
  const [instance] = await db
    .select({ id: entityInstances.id })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.workflowId, workflowId),
        eq(entityInstances.tenantId, tenantId),
      ),
    )
    .limit(1);

  if (instance) {
    throw new WorkflowError("WORKFLOW_HAS_ACTIVE_INSTANCES", { workflowId });
  }

  await db
    .delete(workflowTransitions)
    .where(
      and(
        eq(workflowTransitions.workflowId, workflowId),
        eq(workflowTransitions.tenantId, tenantId),
      ),
    );
  await db
    .delete(workflowStates)
    .where(
      and(
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
      ),
    );
  await db
    .delete(workflows)
    .where(and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)));

  logger.info({ tenantId, workflowId }, "Workflow deleted");
}

// ── State CRUD ────────────────────────────────────────────────────────────────

export async function assertWorkflowOwned(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  caller: WorkflowCaller,
): Promise<void> {
  const [row] = await db
    .select({
      id: workflows.id,
      createdBy: workflows.createdBy,
      assignedTo: workflows.assignedTo,
    })
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)))
    .limit(1);

  if (!row) throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
  if (
    !caller.isGlobalAdmin &&
    !isWorkflowAdmin(caller.userId, {
      createdBy: row.createdBy ?? null,
      assignedTo: row.assignedTo ?? [],
    })
  ) {
    throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });
  }
}

// If the first state ever created on a workflow is terminal, the auto-heal
// below intentionally skips (a terminal initial state would make every new
// entity instance start and end in the same state) — initialState stays
// orphaned in that case, silently, with no error surfaced to the caller.
// The next non-terminal state added still won't heal it either, since the
// heal only fires when existingStateCount === 0. Callers relying on
// initialState being valid after addWorkflowState should check
// updateWorkflow's WORKFLOW_INITIAL_STATE_INVALID path or verify the
// returned workflow's initialState explicitly.
export async function addWorkflowState(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  caller: WorkflowCaller,
  input: CreateWorkflowStateInput,
): Promise<WorkflowState> {
  await assertWorkflowOwned(db, tenantId, workflowId, caller);
  // A transition may name a state before it exists, so a flagged transition can already lead to
  // the name of a final state being added now.
  if (input.isTerminal === true) {
    await assertNoServicePermittedInto(db, tenantId, workflowId, input.name);
  }

  // createWorkflow sets initialState to a guessed slug before any states
  // exist (see apps/admin-ui create.tsx) — nothing renames a state to match
  // it unless the user happens to pick that exact name, leaving initialState
  // permanently orphaned. Auto-heal by pointing it at the workflow's first
  // real state the moment one is created.
  const [countRow] = await db
    .select({ value: count() })
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
      ),
    );
  const existingStateCount = countRow?.value ?? 0;

  const [row] = await db
    .insert(workflowStates)
    .values({
      tenantId,
      workflowId,
      name: input.name,
      label: input.label,
      color: input.color,
      isTerminal: input.isTerminal ?? false,
      slaHours: input.slaHours ?? null,
      sortOrder: input.sortOrder ?? 0,
    })
    .returning();

  if (!row) throw new WorkflowError("WORKFLOW_STATE_NOT_FOUND");

  if (existingStateCount === 0 && !row.isTerminal) {
    await db
      .update(workflows)
      .set({ initialState: row.name })
      .where(
        and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)),
      );
  }

  logger.info(
    { tenantId, workflowId, stateId: row.id },
    "Workflow state added",
  );
  return rowToState(row);
}

export async function updateWorkflowState(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  stateId: string,
  caller: WorkflowCaller,
  input: UpdateWorkflowStateInput,
): Promise<WorkflowState> {
  await assertWorkflowOwned(db, tenantId, workflowId, caller);

  const [current] = await db
    .select()
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.id, stateId),
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
      ),
    )
    .limit(1);
  if (!current)
    throw new WorkflowError("WORKFLOW_STATE_NOT_FOUND", { stateId });

  const newName =
    input.name !== undefined && input.name !== current.name
      ? input.name
      : undefined;
  const renaming = newName !== undefined;

  // Renaming a state's internal name requires cascading the change into every
  // workflow_transitions row (fromState/toState), the workflow's initialState,
  // AND every entity_instances row currently sitting in this state — all of
  // those columns store the name string directly, not the state's row id.
  // Missing the entity_instances cascade would leave in-flight tickets with a
  // currentState that no longer matches anything, silently stuck (their
  // currentState would never again equal any transition's fromState).
  if (newName !== undefined) {
    // #1694: the workflow, then the step, as a delete takes them. An item being moved into the old
    // name then commits first, and the rename below carries it.
    await lockWorkflow(db, tenantId, workflowId);
    await lockStatesForDelete(db, tenantId, workflowId, [stateId]);
    const [duplicate] = await db
      .select({ id: workflowStates.id })
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.workflowId, workflowId),
          eq(workflowStates.tenantId, tenantId),
          eq(workflowStates.name, newName),
        ),
      )
      .limit(1);
    if (duplicate) {
      throw new WorkflowError("WORKFLOW_STATE_NAME_TAKEN", { name: newName });
    }
    await assertStateNotNamedByRule(
      db,
      tenantId,
      workflowId,
      current.name,
      stateId,
    );
  }

  if (input.isTerminal === true && !current.isTerminal) {
    await assertNoServicePermittedInto(db, tenantId, workflowId, current.name);
  }
  // A final state renamed onto a name that flagged transitions already point at would make them
  // lead into a final step without either save check seeing it.
  if (newName !== undefined && (input.isTerminal ?? current.isTerminal)) {
    await assertNoServicePermittedInto(db, tenantId, workflowId, newName);
  }

  const updates: Partial<typeof workflowStates.$inferInsert> = {};
  if (newName !== undefined) updates.name = newName;
  if (input.label !== undefined) updates.label = input.label;
  if (input.color !== undefined) updates.color = input.color;
  if (input.isTerminal !== undefined) updates.isTerminal = input.isTerminal;
  if (input.slaHours !== undefined) updates.slaHours = input.slaHours;
  if (input.sortOrder !== undefined) updates.sortOrder = input.sortOrder;

  // Turning is_terminal off reopens the items in this state (trigger, migration 0192); if one of
  // them shares a source pair with another open work item, the unique index refuses the edit.
  let row: typeof workflowStates.$inferSelect | undefined;
  try {
    [row] = await db
      .update(workflowStates)
      .set(updates)
      .where(
        and(
          eq(workflowStates.id, stateId),
          eq(workflowStates.workflowId, workflowId),
          eq(workflowStates.tenantId, tenantId),
        ),
      )
      .returning();
  } catch (err) {
    if (isOpenSourceRefViolation(err)) {
      throw new WorkflowError("SOURCE_REF_OPEN", { stateId });
    }
    throw err;
  }

  if (!row) throw new WorkflowError("WORKFLOW_STATE_NOT_FOUND", { stateId });

  if (renaming) {
    const oldName = current.name;
    const finalName = row.name;
    await db
      .update(workflowTransitions)
      .set({ fromState: finalName })
      .where(
        and(
          eq(workflowTransitions.workflowId, workflowId),
          eq(workflowTransitions.tenantId, tenantId),
          eq(workflowTransitions.fromState, oldName),
        ),
      );
    await db
      .update(workflowTransitions)
      .set({ toState: finalName })
      .where(
        and(
          eq(workflowTransitions.workflowId, workflowId),
          eq(workflowTransitions.tenantId, tenantId),
          eq(workflowTransitions.toState, oldName),
        ),
      );
    await db
      .update(workflows)
      .set({ initialState: finalName })
      .where(
        and(
          eq(workflows.id, workflowId),
          eq(workflows.tenantId, tenantId),
          eq(workflows.initialState, oldName),
        ),
      );
    await db
      .update(entityInstances)
      .set({ currentState: finalName })
      .where(
        and(
          eq(entityInstances.workflowId, workflowId),
          eq(entityInstances.tenantId, tenantId),
          eq(entityInstances.currentState, oldName),
        ),
      );
    logger.info(
      { tenantId, workflowId, stateId, oldName, newName: finalName },
      "Workflow state renamed — cascaded to transitions/initialState/entity_instances",
    );
  }

  logger.info({ tenantId, workflowId, stateId }, "Workflow state updated");
  return rowToState(row);
}

/**
 * Deletes a workflow state.
 * WARNING: The `db` parameter must be an active transaction (Tx) to ensure the
 * parent-first row locks (.for("update")) hold for the duration of the checks
 * and delete, preventing TOCTOU race conditions (#311).
 */
export async function deleteWorkflowState(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  stateId: string,
  caller: WorkflowCaller,
): Promise<void> {
  await assertWorkflowOwned(db, tenantId, workflowId, caller);

  // 1. Lock parent workflow row first to prevent lock-ordering deadlocks (#311)
  const [wf] = await db
    .select({ initialState: workflows.initialState })
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)))
    // NO KEY UPDATE, as the canvas save: a transition holding the step's row goes on to insert its
    // event, which references this row, and FOR UPDATE would deadlock the two (#1694).
    .for("no key update")
    .limit(1);

  if (!wf) throw new WorkflowError("WORKFLOW_NOT_FOUND", { workflowId });

  // 2. Lock child state row second
  const [state] = await db
    .select({ name: workflowStates.name })
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.id, stateId),
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
      ),
    )
    .for("update")
    .limit(1);

  if (!state) throw new WorkflowError("WORKFLOW_STATE_NOT_FOUND", { stateId });

  // Block if this state is the workflow's designated initialState (#310)
  if (wf.initialState === state.name) {
    throw new WorkflowError("WORKFLOW_STATE_IN_USE", { stateId });
  }

  await assertStateNotNamedByRule(
    db,
    tenantId,
    workflowId,
    state.name,
    stateId,
  );

  // Block if any transition references this state
  const [ref] = await db
    .select({ id: workflowTransitions.id })
    .from(workflowTransitions)
    .where(
      and(
        eq(workflowTransitions.workflowId, workflowId),
        eq(workflowTransitions.tenantId, tenantId),
        or(
          eq(workflowTransitions.fromState, state.name),
          eq(workflowTransitions.toState, state.name),
        ),
      ),
    )
    .limit(1);

  if (ref) throw new WorkflowError("WORKFLOW_STATE_IN_USE", { stateId });

  // Block if any entity instance currently sits in this state (#301, #1661) —
  // currentState has no FK to workflow_states, so this is the only guard.
  await assertStatesNotOccupied(db, tenantId, workflowId, [state.name], {
    stateId,
  });

  await db
    .delete(workflowStates)
    .where(
      and(
        eq(workflowStates.id, stateId),
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
      ),
    );

  logger.info({ tenantId, workflowId, stateId }, "Workflow state deleted");
}

// ── Transition CRUD ───────────────────────────────────────────────────────────

/**
 * An `actor_not_prior_actor` rule's `states` are matched against the `from_state` recorded on
 * past events. A name no state has would never match, so the rule would block nobody: it fails
 * open. Checked whenever a transition's conditions are written.
 */
async function assertRuleStatesExist(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  conditions: TransitionConditionTree | null | undefined,
): Promise<void> {
  const named = collectRuleStates(conditions ?? null);
  if (named.length === 0) return;
  const rows = await db
    .select({ name: workflowStates.name })
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
      ),
    );
  const known = new Set(rows.map((r) => r.name));
  const unknown = [...new Set(named)].filter((n) => !known.has(n));
  if (unknown.length > 0) {
    throw new WorkflowError("WORKFLOW_CONDITION_STATE_UNKNOWN", { unknown });
  }
}

/**
 * Refuses deleting any step name that still has an entity instance in it (#301, #1661).
 * `current_state` has no FK to `workflow_states`, so deleting an occupied step permanently
 * orphans those items and leaves migration 0192's `closed_at` stale. Soft-deleted rows are
 * intentionally included because `restoreEntity` can restore them back into `current_state`.
 */
export async function assertStatesNotOccupied(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  stateNames: ReadonlyArray<string>,
  meta?: Record<string, unknown>,
): Promise<void> {
  if (stateNames.length === 0) return;
  const uniqueNames = [...new Set(stateNames)];
  // Deleted items count too: restoring one puts it back in its step.
  const occupied = await db
    .select({ name: entityInstances.currentState, count: count() })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.workflowId, workflowId),
        eq(entityInstances.tenantId, tenantId),
        inArray(entityInstances.currentState, uniqueNames),
      ),
    )
    .groupBy(entityInstances.currentState)
    .orderBy(entityInstances.currentState);

  if (occupied.length > 0) {
    throw new WorkflowError("WORKFLOW_STATE_IN_USE", { ...meta, occupied });
  }
}

/**
 * Locks steps about to be deleted, before their items are counted. See lockStateForEntry in
 * @platform/entity-engine for the other side.
 */
export async function lockStatesForDelete(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  stateIds: ReadonlyArray<string>,
): Promise<void> {
  if (stateIds.length === 0) return;
  await db
    .select({ id: workflowStates.id })
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.workflowId, workflowId),
        eq(workflowStates.tenantId, tenantId),
        inArray(workflowStates.id, [...stateIds]),
      ),
    )
    .for("update");
}

/**
 * A state a segregation rule names cannot be renamed or deleted. Past events keep the name they
 * were written with (the log is immutable), so a rename would leave the rule matching nothing
 * for everything that happened before it, and a deletion would leave it matching nothing at all.
 * Change the rule first.
 */
export async function assertStateNotNamedByRule(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  stateName: string,
  stateId: string,
): Promise<void> {
  // A scan of this workflow's transitions in JS, on purpose: a workflow has a handful of
  // transitions, this runs only on a rename or delete, and the names live inside jsonb trees of
  // varying shape. A GIN index over `conditions` would not simplify this (the match is over
  // arbitrary nested `states` arrays) and would add write cost to every transition edit.
  const rows = await db
    .select({ conditions: workflowTransitions.conditions })
    .from(workflowTransitions)
    .where(
      and(
        eq(workflowTransitions.workflowId, workflowId),
        eq(workflowTransitions.tenantId, tenantId),
      ),
    );
  const named = rows.some((r) =>
    collectRuleStates(r.conditions as TransitionConditionTree | null).includes(
      stateName,
    ),
  );
  if (named) {
    throw new WorkflowError("WORKFLOW_STATE_IN_USE", {
      stateId,
      reason: "named by a segregation-of-duties rule",
    });
  }
}

/**
 * V6 compares a transition's flag with its target state's isTerminal, which two different rows
 * hold. Both edit paths take this lock first, so a state turning terminal and a transition into it
 * being flagged cannot commit side by side. `db` must be a transaction for the lock to hold.
 * NO KEY UPDATE, so inserts that only reference the workflow (workflow_events) are not held back;
 * the canvas save takes the same mode.
 */
async function lockWorkflow(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
): Promise<void> {
  await db
    .select({ id: workflows.id })
    .from(workflows)
    .where(and(eq(workflows.id, workflowId), eq(workflows.tenantId, tenantId)))
    .for("no key update")
    .limit(1);
}

/** V6: a state about to be final may have no service-permitted transition leading into it. */
async function assertNoServicePermittedInto(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  stateName: string,
): Promise<void> {
  await lockWorkflow(db, tenantId, workflowId);
  const flagged = await db
    .select({
      id: workflowTransitions.id,
      fromState: workflowTransitions.fromState,
      toState: workflowTransitions.toState,
      label: workflowTransitions.label,
      servicePermitted: workflowTransitions.servicePermitted,
    })
    .from(workflowTransitions)
    .where(
      and(
        eq(workflowTransitions.workflowId, workflowId),
        eq(workflowTransitions.tenantId, tenantId),
        eq(workflowTransitions.toState, stateName),
        eq(workflowTransitions.servicePermitted, true),
      ),
    );
  if (flagged.length > 0) throwServicePermittedTerminal(flagged);
}

export async function assertServicePermittedValid(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  transitions: ReadonlyArray<ServicePermittedCandidate>,
): Promise<void> {
  if (!transitions.some((t) => t.servicePermitted)) return;
  await lockWorkflow(db, tenantId, workflowId);
  const terminalSet = await loadTerminalStates(db, tenantId, workflowId);
  const terminalOffending = findServicePermittedTerminal(
    transitions,
    terminalSet,
  );
  if (terminalOffending.length > 0)
    throwServicePermittedTerminal(terminalOffending);
  const decidingOffending = findServicePermittedInvalid(
    transitions,
    terminalSet,
  );
  if (decidingOffending.length > 0)
    throwServicePermittedDeciding(decidingOffending);
}

export interface ServicePermittedTransitionItem {
  id: string;
  workflowId: string;
  workflowName: string;
  fromState: string;
  toState: string;
  label: string | null;
  outcome: TransitionOutcome | null;
  deciding: boolean;
  servicePermitted: boolean;
  servicePermittedClearedAt: Date | null;
  servicePermittedClearedBy: string | null;
}

/**
 * Integration contract R17 / transition-outcomes R6 (#1607):
 * lists every transition in the tenant currently flagged `servicePermitted`, plus every
 * transition whose flag was cleared by saving a deciding outcome (with when and by whom).
 */
export async function listServicePermittedTransitions(
  db: DbOrTx,
  tenantId: string,
): Promise<ServicePermittedTransitionItem[]> {
  const rows = await db
    .select({
      id: workflowTransitions.id,
      workflowId: workflowTransitions.workflowId,
      workflowName: workflows.name,
      fromState: workflowTransitions.fromState,
      toState: workflowTransitions.toState,
      label: workflowTransitions.label,
      outcome: workflowTransitions.outcome,
      servicePermitted: workflowTransitions.servicePermitted,
      servicePermittedClearedAt: workflowTransitions.servicePermittedClearedAt,
      servicePermittedClearedBy: workflowTransitions.servicePermittedClearedBy,
    })
    .from(workflowTransitions)
    .innerJoin(
      workflows,
      and(
        eq(workflows.id, workflowTransitions.workflowId),
        eq(workflows.tenantId, tenantId),
      ),
    )
    .where(
      and(
        eq(workflowTransitions.tenantId, tenantId),
        or(
          eq(workflowTransitions.servicePermitted, true),
          sql`${workflowTransitions.servicePermittedClearedAt} IS NOT NULL`,
        ),
      ),
    )
    .orderBy(asc(workflows.name), asc(workflowTransitions.sortOrder));

  if (rows.length === 0) return [];

  const workflowIds = [...new Set(rows.map((r) => r.workflowId))];
  const terminalRows = await db
    .select({
      workflowId: workflowStates.workflowId,
      name: workflowStates.name,
    })
    .from(workflowStates)
    .where(
      and(
        eq(workflowStates.tenantId, tenantId),
        inArray(workflowStates.workflowId, workflowIds),
        eq(workflowStates.isTerminal, true),
      ),
    );
  const terminalByWf = new Map<string, Set<string>>();
  for (const s of terminalRows) {
    let set = terminalByWf.get(s.workflowId);
    if (!set) {
      set = new Set<string>();
      terminalByWf.set(s.workflowId, set);
    }
    set.add(s.name);
  }

  return rows.map((r) => {
    const outcome = (r.outcome as TransitionOutcome | null) ?? null;
    const isTerm = terminalByWf.get(r.workflowId)?.has(r.toState) ?? false;
    return {
      id: r.id,
      workflowId: r.workflowId,
      workflowName: r.workflowName,
      fromState: r.fromState,
      toState: r.toState,
      label: r.label ?? null,
      outcome,
      deciding: isTransitionDeciding(outcome, isTerm),
      servicePermitted: r.servicePermitted,
      servicePermittedClearedAt: r.servicePermittedClearedAt ?? null,
      servicePermittedClearedBy: r.servicePermittedClearedBy ?? null,
    };
  });
}

export async function addWorkflowTransition(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  caller: WorkflowCaller,
  input: CreateWorkflowTransitionInput,
): Promise<WorkflowTransition> {
  await assertWorkflowOwned(db, tenantId, workflowId, caller);
  // #1694: so a step delete cannot miss a transition that is being written.
  await lockWorkflow(db, tenantId, workflowId);
  await assertRuleStatesExist(db, tenantId, workflowId, input.conditions);
  if (input.servicePermitted === true) {
    await assertServicePermittedValid(db, tenantId, workflowId, [
      {
        id: null,
        fromState: input.fromState,
        toState: input.toState,
        label: input.label ?? null,
        servicePermitted: true,
        outcome: input.outcome ?? null,
      },
    ]);
  }

  const [row] = await db
    .insert(workflowTransitions)
    .values({
      tenantId,
      workflowId,
      fromState: input.fromState,
      toState: input.toState,
      label: input.label ?? null,
      allowedRoles: input.allowedRoles ?? [],
      conditions: (input.conditions as Record<string, unknown> | null) ?? null,
      requiresComment: input.requiresComment ?? false,
      requiresFields: input.requiresFields ?? [],
      servicePermitted: input.servicePermitted ?? false,
      outcome: input.outcome ?? null,
    })
    .returning();

  if (!row) throw new WorkflowError("WORKFLOW_TRANSITION_NOT_FOUND");

  const terminalStates = await loadTerminalStates(db, tenantId, workflowId);
  logger.info(
    { tenantId, workflowId, transitionId: row.id },
    "Workflow transition added",
  );
  return rowToTransition(row, terminalStates);
}

export async function updateWorkflowTransition(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  transitionId: string,
  caller: WorkflowCaller,
  input: UpdateWorkflowTransitionInput,
): Promise<WorkflowTransition & { servicePermittedCleared?: boolean }> {
  await assertWorkflowOwned(db, tenantId, workflowId, caller);
  // #1694: so a step delete cannot miss a transition that is being written.
  await lockWorkflow(db, tenantId, workflowId);
  await assertRuleStatesExist(db, tenantId, workflowId, input.conditions);

  const updates: Partial<typeof workflowTransitions.$inferInsert> = {};
  if (input.label !== undefined) updates.label = input.label;
  if (input.allowedRoles !== undefined)
    updates.allowedRoles = input.allowedRoles;
  if (input.conditions !== undefined)
    updates.conditions =
      (input.conditions as Record<string, unknown> | null) ?? null;
  if (input.requiresComment !== undefined)
    updates.requiresComment = input.requiresComment;
  if (input.requiresFields !== undefined)
    updates.requiresFields = input.requiresFields;
  if (input.outcome !== undefined) updates.outcome = input.outcome;

  let servicePermittedCleared = false;
  if (input.servicePermitted !== undefined || input.outcome !== undefined) {
    // Lock workflow row so a flag save and an outcome save cannot interleave (spec T2).
    await lockWorkflow(db, tenantId, workflowId);
    const [existing] = await db
      .select({
        id: workflowTransitions.id,
        fromState: workflowTransitions.fromState,
        toState: workflowTransitions.toState,
        label: workflowTransitions.label,
        servicePermitted: workflowTransitions.servicePermitted,
        outcome: workflowTransitions.outcome,
      })
      .from(workflowTransitions)
      .where(
        and(
          eq(workflowTransitions.id, transitionId),
          eq(workflowTransitions.workflowId, workflowId),
          eq(workflowTransitions.tenantId, tenantId),
        ),
      )
      .limit(1);

    if (existing) {
      const nextOutcome =
        input.outcome !== undefined
          ? input.outcome
          : ((existing.outcome as TransitionOutcome | null) ?? null);
      const nextFlag = input.servicePermitted ?? existing.servicePermitted;

      if (input.servicePermitted === true) {
        // Explicit attempt to set servicePermitted=true (including combined save with a deciding outcome): 422.
        await assertServicePermittedValid(db, tenantId, workflowId, [
          {
            id: existing.id,
            fromState: existing.fromState,
            toState: existing.toState,
            label: input.label ?? existing.label,
            servicePermitted: true,
            outcome: nextOutcome,
          },
        ]);
        updates.servicePermitted = true;
      } else if (input.servicePermitted === false) {
        updates.servicePermitted = false;
      } else if (
        existing.servicePermitted &&
        nextFlag &&
        input.outcome !== undefined
      ) {
        // R6: saving a deciding outcome on an already-flagged transition without touching the flag
        // clears the flag in the same save, recording when and by whom.
        const terminalSet = await loadTerminalStates(db, tenantId, workflowId);
        if (
          isTransitionDeciding(nextOutcome, terminalSet.has(existing.toState))
        ) {
          updates.servicePermitted = false;
          updates.servicePermittedClearedAt = new Date();
          updates.servicePermittedClearedBy = caller.userId;
          servicePermittedCleared = true;
        }
      }
    } else if (input.servicePermitted !== undefined) {
      updates.servicePermitted = input.servicePermitted;
    }
  }

  const [row] = await db
    .update(workflowTransitions)
    .set(updates)
    .where(
      and(
        eq(workflowTransitions.id, transitionId),
        eq(workflowTransitions.workflowId, workflowId),
        eq(workflowTransitions.tenantId, tenantId),
      ),
    )
    .returning();

  if (!row)
    throw new WorkflowError("WORKFLOW_TRANSITION_NOT_FOUND", { transitionId });

  const terminalStates = await loadTerminalStates(db, tenantId, workflowId);
  logger.info(
    { tenantId, workflowId, transitionId, servicePermittedCleared },
    "Workflow transition updated",
  );
  return {
    ...rowToTransition(row, terminalStates),
    ...(servicePermittedCleared ? { servicePermittedCleared: true } : {}),
  };
}

export async function deleteWorkflowTransition(
  db: DbOrTx,
  tenantId: string,
  workflowId: string,
  transitionId: string,
  caller: WorkflowCaller,
): Promise<void> {
  await assertWorkflowOwned(db, tenantId, workflowId, caller);

  const [row] = await db
    .delete(workflowTransitions)
    .where(
      and(
        eq(workflowTransitions.id, transitionId),
        eq(workflowTransitions.workflowId, workflowId),
        eq(workflowTransitions.tenantId, tenantId),
      ),
    )
    .returning({ id: workflowTransitions.id });

  if (!row)
    throw new WorkflowError("WORKFLOW_TRANSITION_NOT_FOUND", { transitionId });

  logger.info(
    { tenantId, workflowId, transitionId },
    "Workflow transition deleted",
  );
}
