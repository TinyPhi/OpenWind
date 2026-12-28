/**
 * Audit entries for edits to a definition: states, transitions, SLA hours and entity fields
 * (#1248, ADR-028 Decision 3). Definitions are edited in place and not versioned, so this trail is
 * how an auditor reconstructs which rules were in force on a given date.
 *
 * Every entry carries the actor, the object and the old and new definition values (names, labels,
 * SLA hours, field configuration). Never record data. Each function writes one entry per request
 * and nothing when nothing changed, and must be called on the same transaction as the write it
 * describes, so a rolled-back edit leaves no entry. Role and condition changes on a transition
 * keep their own actions in audit-workflow-access.ts.
 */
import { writeAuditEntry } from "@platform/audit";
import { sameJson } from "./audit-workflow-access.js";

type AuditDb = Parameters<typeof writeAuditEntry>[0];

interface Actor {
  tenantId: string;
  actorId: string;
}

export interface StateDefinition {
  id: string;
  name: string;
  label: string;
  color: string | null;
  isTerminal: boolean;
  slaHours: number | null;
  sortOrder: number;
}

const STATE_ATTRIBUTES = [
  "name",
  "label",
  "color",
  "isTerminal",
  "sortOrder",
] as const;

function stateSnapshot(s: StateDefinition): Record<string, unknown> {
  return {
    name: s.name,
    label: s.label,
    color: s.color,
    isTerminal: s.isTerminal,
    slaHours: s.slaHours,
    sortOrder: s.sortOrder,
  };
}

function stateRefs(states: readonly StateDefinition[]): unknown[] {
  return states.map((s) => ({ stateId: s.id, name: s.name }));
}

export async function auditStatesAdded(
  tx: AuditDb,
  input: Actor & { workflowId: string; states: readonly StateDefinition[] },
): Promise<void> {
  if (input.states.length === 0) return;
  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    resourceType: "workflow",
    resourceId: input.workflowId,
    action: "workflow.state_added",
    beforeSnapshot: null,
    afterSnapshot: Object.fromEntries(
      input.states.map((s) => [s.id, stateSnapshot(s)]),
    ),
    metadata: { states: stateRefs(input.states) },
  });
}

export async function auditStatesRemoved(
  tx: AuditDb,
  input: Actor & { workflowId: string; states: readonly StateDefinition[] },
): Promise<void> {
  if (input.states.length === 0) return;
  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    resourceType: "workflow",
    resourceId: input.workflowId,
    action: "workflow.state_removed",
    beforeSnapshot: Object.fromEntries(
      input.states.map((s) => [s.id, stateSnapshot(s)]),
    ),
    afterSnapshot: null,
    metadata: { states: stateRefs(input.states) },
  });
}

export interface StateChange {
  before: StateDefinition;
  after: StateDefinition;
}

/**
 * A change to a state's name, label, colour, terminal flag or position writes
 * `workflow.state_updated`; a change to its SLA hours writes `workflow.sla_hours_updated`, so the
 * history of an SLA can be read on its own. One request that changes both writes both.
 */
export async function auditStateChanges(
  tx: AuditDb,
  input: Actor & { workflowId: string; changes: readonly StateChange[] },
): Promise<void> {
  const edited = input.changes.filter((ch) =>
    STATE_ATTRIBUTES.some((k) => ch.before[k] !== ch.after[k]),
  );
  if (edited.length > 0) {
    const pick = (
      s: StateDefinition,
      ch: StateChange,
    ): Record<string, unknown> =>
      Object.fromEntries(
        STATE_ATTRIBUTES.filter((k) => ch.before[k] !== ch.after[k]).map(
          (k) => [k, s[k]],
        ),
      );
    await writeAuditEntry(tx, {
      tenantId: input.tenantId,
      actorId: input.actorId,
      actorType: "user",
      resourceType: "workflow",
      resourceId: input.workflowId,
      action: "workflow.state_updated",
      beforeSnapshot: Object.fromEntries(
        edited.map((ch) => [ch.before.id, pick(ch.before, ch)]),
      ),
      afterSnapshot: Object.fromEntries(
        edited.map((ch) => [ch.after.id, pick(ch.after, ch)]),
      ),
      metadata: {
        states: edited.map((ch) => ({
          stateId: ch.after.id,
          name: ch.after.name,
          renamed: ch.before.name !== ch.after.name,
        })),
      },
    });
  }

  const sla = input.changes.filter(
    (ch) => ch.before.slaHours !== ch.after.slaHours,
  );
  if (sla.length > 0) {
    await writeAuditEntry(tx, {
      tenantId: input.tenantId,
      actorId: input.actorId,
      actorType: "user",
      resourceType: "workflow",
      resourceId: input.workflowId,
      action: "workflow.sla_hours_updated",
      beforeSnapshot: Object.fromEntries(
        sla.map((ch) => [ch.before.id, { slaHours: ch.before.slaHours }]),
      ),
      afterSnapshot: Object.fromEntries(
        sla.map((ch) => [ch.after.id, { slaHours: ch.after.slaHours }]),
      ),
      metadata: {
        states: sla.map((ch) => ({
          stateId: ch.after.id,
          name: ch.after.name,
        })),
      },
    });
  }
}

export interface TransitionDefinition {
  id: string;
  fromState: string;
  toState: string;
  label: string | null;
  requiresComment: boolean;
  requiresFields: readonly string[];
  servicePermitted: boolean;
}

function transitionSnapshot(t: TransitionDefinition): Record<string, unknown> {
  return {
    fromState: t.fromState,
    toState: t.toState,
    label: t.label,
    requiresComment: t.requiresComment,
    requiresFields: [...t.requiresFields],
    servicePermitted: t.servicePermitted,
  };
}

export interface ServicePermittedChange {
  transitionId: string;
  fromState: string;
  toState: string;
  before: boolean;
  after: boolean;
}

/**
 * Integration contract R17: setting or clearing `servicePermitted` on an existing transition is
 * in the workflow's audit history. One entry per save; unchanged flags are left out.
 */
export async function auditServicePermittedChanges(
  tx: AuditDb,
  input: Actor & {
    workflowId: string;
    changes: readonly ServicePermittedChange[];
  },
): Promise<void> {
  const changed = input.changes.filter((ch) => ch.before !== ch.after);
  if (changed.length === 0) return;
  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    resourceType: "workflow",
    resourceId: input.workflowId,
    action: "workflow.transition_service_permitted_updated",
    beforeSnapshot: Object.fromEntries(
      changed.map((ch) => [ch.transitionId, { servicePermitted: ch.before }]),
    ),
    afterSnapshot: Object.fromEntries(
      changed.map((ch) => [ch.transitionId, { servicePermitted: ch.after }]),
    ),
    metadata: {
      transitions: changed.map((ch) => ({
        transitionId: ch.transitionId,
        fromState: ch.fromState,
        toState: ch.toState,
      })),
    },
  });
}

async function auditTransitions(
  tx: AuditDb,
  input: Actor & {
    workflowId: string;
    transitions: readonly TransitionDefinition[];
  },
  action: "workflow.transition_added" | "workflow.transition_removed",
): Promise<void> {
  if (input.transitions.length === 0) return;
  const snapshots = Object.fromEntries(
    input.transitions.map((t) => [t.id, transitionSnapshot(t)]),
  );
  const adding = action === "workflow.transition_added";
  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    resourceType: "workflow",
    resourceId: input.workflowId,
    action,
    beforeSnapshot: adding ? null : snapshots,
    afterSnapshot: adding ? snapshots : null,
    metadata: {
      transitions: input.transitions.map((t) => ({
        transitionId: t.id,
        fromState: t.fromState,
        toState: t.toState,
      })),
    },
  });
}

export function auditTransitionsAdded(
  tx: AuditDb,
  input: Actor & {
    workflowId: string;
    transitions: readonly TransitionDefinition[];
  },
): Promise<void> {
  return auditTransitions(tx, input, "workflow.transition_added");
}

export function auditTransitionsRemoved(
  tx: AuditDb,
  input: Actor & {
    workflowId: string;
    transitions: readonly TransitionDefinition[];
  },
): Promise<void> {
  return auditTransitions(tx, input, "workflow.transition_removed");
}

export interface TransitionOutcomeChange {
  transitionId: string;
  fromState: string;
  toState: string;
  before: string | null;
  after: string | null;
}

export async function auditTransitionOutcomeChanges(
  tx: AuditDb,
  input: Actor & {
    workflowId: string;
    changes: readonly TransitionOutcomeChange[];
  },
): Promise<void> {
  const changed = input.changes.filter((ch) => ch.before !== ch.after);
  if (changed.length === 0) return;
  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    resourceType: "workflow",
    resourceId: input.workflowId,
    action: "workflow.transition_outcome_updated",
    beforeSnapshot: Object.fromEntries(
      changed.map((ch) => [ch.transitionId, { outcome: ch.before }]),
    ),
    afterSnapshot: Object.fromEntries(
      changed.map((ch) => [ch.transitionId, { outcome: ch.after }]),
    ),
    metadata: {
      transitions: changed.map((ch) => ({
        transitionId: ch.transitionId,
        fromState: ch.fromState,
        toState: ch.toState,
      })),
    },
  });
}

export interface FieldDefinition {
  id: string;
  name: string;
  label: string;
  fieldType: string;
  config: Record<string, unknown>;
  isRequired: boolean;
  isIndexed: boolean;
  sortOrder: number;
  sensitivity: string;
}

function fieldSnapshot(f: FieldDefinition): Record<string, unknown> {
  return {
    name: f.name,
    label: f.label,
    fieldType: f.fieldType,
    config: f.config,
    isRequired: f.isRequired,
    isIndexed: f.isIndexed,
    sortOrder: f.sortOrder,
    sensitivity: f.sensitivity,
  };
}

const FIELD_ATTRIBUTES = [
  "label",
  "config",
  "isRequired",
  "isIndexed",
  "sortOrder",
  "sensitivity",
] as const;

export async function auditFieldAdded(
  tx: AuditDb,
  input: Actor & { entityTypeId: string; field: FieldDefinition },
): Promise<void> {
  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    resourceType: "entity_field",
    resourceId: input.field.id,
    action: "entity_field.added",
    beforeSnapshot: null,
    afterSnapshot: fieldSnapshot(input.field),
    metadata: { entityTypeId: input.entityTypeId, fieldName: input.field.name },
  });
}

export async function auditFieldRemoved(
  tx: AuditDb,
  input: Actor & { entityTypeId: string; field: FieldDefinition },
): Promise<void> {
  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    resourceType: "entity_field",
    resourceId: input.field.id,
    action: "entity_field.removed",
    beforeSnapshot: fieldSnapshot(input.field),
    afterSnapshot: null,
    metadata: { entityTypeId: input.entityTypeId, fieldName: input.field.name },
  });
}

/** Writes nothing when none of label, config, required, indexed, order or sensitivity changed. */
export interface ColumnSensitivityChange {
  column: string;
  /** null: the column had no level of its own ("same as the table"). */
  old: string | null;
  new: string | null;
}

function columnLevels(config: unknown): Map<string, string | null> {
  const levels = new Map<string, string | null>();
  const columns =
    typeof config === "object" && config !== null
      ? (config as Record<string, unknown>)["columns"]
      : undefined;
  if (!Array.isArray(columns)) return levels;
  for (const column of columns) {
    if (typeof column !== "object" || column === null) continue;
    const { key, sensitivity } = column as Record<string, unknown>;
    if (typeof key !== "string") continue;
    levels.set(key, typeof sensitivity === "string" ? sensitivity : null);
  }
  return levels;
}

/**
 * The columns of a line-items field whose own sensitivity changed between two definitions (spec R5).
 * A column that is new or gone is not a change of level: the definition diff in the same entry shows it.
 * Takes any stored config, never throws, and returns nothing for a config that has no columns.
 */
export function columnSensitivityChanges(
  before: unknown,
  after: unknown,
): ColumnSensitivityChange[] {
  const was = columnLevels(before);
  const changes: ColumnSensitivityChange[] = [];
  for (const [column, level] of columnLevels(after)) {
    if (!was.has(column)) continue;
    const old = was.get(column) ?? null;
    if (old !== level) changes.push({ column, old, new: level });
  }
  return changes;
}

export async function auditFieldUpdated(
  tx: AuditDb,
  input: Actor & {
    entityTypeId: string;
    before: FieldDefinition;
    after: FieldDefinition;
  },
): Promise<void> {
  const changed = FIELD_ATTRIBUTES.filter(
    (k) => !sameJson(input.before[k], input.after[k]),
  );
  if (changed.length === 0) return;
  // A column's level sits inside `config`, where a plain diff would bury it: name it, as a field's
  // own level is named in `changed` (spec R5). Definitions only, never a row.
  const columnSensitivity =
    input.after.fieldType === "line_items"
      ? columnSensitivityChanges(input.before.config, input.after.config)
      : [];
  await writeAuditEntry(tx, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    resourceType: "entity_field",
    resourceId: input.after.id,
    action: "entity_field.updated",
    beforeSnapshot: Object.fromEntries(
      changed.map((k) => [k, input.before[k]]),
    ),
    afterSnapshot: Object.fromEntries(changed.map((k) => [k, input.after[k]])),
    metadata: {
      entityTypeId: input.entityTypeId,
      fieldName: input.after.name,
      changed: [...changed],
      ...(columnSensitivity.length > 0 ? { columnSensitivity } : {}),
    },
  });
}
