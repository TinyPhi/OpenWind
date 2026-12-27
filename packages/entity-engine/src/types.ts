import type { FieldType } from "./field-types.js";
import type { FieldError } from "./errors.js";
import type { TicketSeverity } from "./severity-and-tags.js";

/** PII classification for a field — controls redaction in workflow_events.metadata. */
export type FieldSensitivity = "public" | "internal" | "pii" | "financial";

export interface EntityType {
  id: string;
  tenantId: string | null;
  name: string;
  plural: string;
  icon: string | null;
  moduleId: string | null;
  allowCustomFields: boolean;
  createdAt: Date;
}

export interface EntityField {
  id: string;
  entityTypeId: string;
  tenantId: string | null;
  name: string;
  label: string;
  fieldType: FieldType;
  config: Record<string, unknown>;
  isRequired: boolean;
  isIndexed: boolean;
  isSystem: boolean;
  sortOrder: number;
  /** PII classification — governs redaction in workflow_events.metadata. */
  sensitivity: FieldSensitivity;
  createdAt: Date;
}

export interface EntityInstance {
  id: string;
  entityTypeId: string;
  tenantId: string;
  workflowId: string | null;
  currentState: string;
  fields: Record<string, unknown>;
  createdBy: string | null;
  assignedTo: string | null;
  /** System field, independent of workflow state/SLA — docs/specs/due-date.md. */
  dueDate: Date | null;
  /**
   * Mandatory-ticket-fields sync, 2026-09-21 (migration 0108). Plain system
   * field like dueDate above, not an entity_fields row. NULL only on rows
   * created before this feature shipped.
   */
  remark: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  /**
   * docs/specs/third-party-api-origin-tagging.md. All three null together means
   * normal human, in-app creation (no origin tag). Never partially set — see
   * migration 0091's DB-level CHECK constraint.
   */
  originMechanism: "api" | "handoff" | null;
  originOidcClientId: string | null;
  originPerformerUserId: string | null;
  /**
   * docs/specs/ticket-severity-and-tags.md. NULL only on rows created before this
   * feature shipped (§V) — every creation path since writes a real value.
   */
  severity: TicketSeverity | null;
  /** Integration contract source block (migration 0192, ADR-012 Amendment 2 C1). */
  sourceSystem?: string | null;
  externalRef?: string | null;
  sourceUrl?: string | null;
  sourceVersion?: string | null;
  sourceRevision?: number | null;
  sourceUpdatedAt?: Date | null;
  closedAt?: Date | null;
}

export interface EntityRelation {
  id: string;
  tenantId: string;
  fromInstanceId: string;
  toInstanceId: string;
  relationType: string;
  createdAt: Date;
  deletedAt: Date | null;
}

export type CreateChildRelationInput = {
  parentId: string;
  childFields: Record<string, unknown>;
  entityTypeId: string;
  assignedTo?: string | undefined;
  createdBy?: string | undefined;
  /** ISO datetime string, or null. Independent of workflow state/SLA. */
  dueDate?: string | null | undefined;
  /** Mandatory-ticket-fields sync, 2026-09-21 — same shape as createEntity's. */
  remark?: string | null | undefined;
  /**
   * ADR-012 Phase C, spec R10 — dual-identity attribution for a third-party
   * sub-ticket creation, mirroring createEntity's actorType/actingPersonId
   * (packages/entity-engine/src/engine.ts). Undefined preserves the
   * pre-existing human-UI behavior (triggeredBy "user"). "service" is a
   * service key's call (#1473), with no acting person.
   */
  actorType?: "user" | "api_key" | "service" | "system" | undefined;
  actingPersonId?: string | undefined;
  /** Extra keys for the create event's metadata, e.g. a service key's apiKeyId (#1473). */
  auditMetadata?: Record<string, unknown> | undefined;
  /**
   * ADR-012 Phase C, spec R9 — an optional caller-supplied cap on the
   * parent's ancestor depth, stricter than the workflow's own general
   * maxChildDepth. Checked under the same row lock createChildRelation
   * already takes on the parent (and reuses the same ancestorDepth
   * computation it already does for its own general depth check) — a
   * separate, unlocked pre-check in the caller would race against a
   * concurrent moveChildRelation call and could be bypassed.
   */
  maxAncestorDepth?: number | undefined;
  /**
   * docs/specs/third-party-api-origin-tagging.md R4 — sub-tickets follow the
   * exact same tagging rules as top-level tickets, own independent tag. Set
   * together or not at all (migration 0091's DB CHECK).
   */
  originMechanism?: "api" | "handoff" | undefined;
  originOidcClientId?: string | undefined;
  originPerformerUserId?: string | undefined;
  /** Defaults to medium. */
  severity?: TicketSeverity | undefined;
  /** Team assignment, stored in `fields.team_id`; same rules as createEntity's teamId. */
  teamId?: string | undefined;
};

export type MoveChildRelationInput = {
  childId: string;
  newParentId: string | null;
};

export type ArchiveResult =
  | { requiresConfirm: true; childCount: number }
  | { archived: true; count: number };

export type CreateEntityInput = {
  entityTypeId: string;
  fields: Record<string, unknown>;
  createdBy?: string | undefined;
  actorId?: string | undefined;
  /** "service" (#1473): a service API key's call, with actorId `service:<id>`. */
  actorType?: "user" | "api_key" | "service" | "system" | undefined;
  /** ADR-012 Phase B, spec R9/GAP-05 — the real person acting through a third-party API key (actorId/actorType above), distinct so the audit trail can search by person or by key independently. */
  actingPersonId?: string | undefined;
  /** Metadata for the "created" audit row only, e.g. the key id behind a service caller (#1473). */
  auditMetadata?: Record<string, unknown> | undefined;
  /** Display name snapshot stored in event metadata for immutable history. */
  actorName?: string | undefined;
  assignedTo?: string | undefined;
  /** ISO datetime string, or null. Independent of workflow state/SLA. */
  dueDate?: string | null | undefined;
  /**
   * Mandatory-ticket-fields sync, 2026-09-21 — required at the route layer
   * like dueDate/assignedTo; createEntity itself does not default or
   * require this, matching dueDate's own pattern.
   */
  remark?: string | null | undefined;
  workflowId?: string | undefined;
  currentState?: string | undefined;
  /**
   * Automation-engine recursion depth (#120/#218), set only by
   * executeCreateEntityAction when this creation is itself driven by an
   * automation rule. Root callers (API routes) must never set this. When
   * present, the resulting entity.created outbox event carries `depth + 1`
   * so apps/worker/src/automation-worker.ts can enforce MAX_DEPTH across the
   * async outbox hop instead of resetting to 0.
   */
  depth?: number | undefined;
  /**
   * docs/specs/third-party-api-origin-tagging.md. Set together or not at
   * all — migration 0091's DB CHECK enforces this; callers passing only one
   * of the three get a rejected insert, not a silently partial origin.
   */
  originMechanism?: "api" | "handoff" | undefined;
  originOidcClientId?: string | undefined;
  originPerformerUserId?: string | undefined;
  /**
   * docs/specs/ticket-severity-and-tags.md R1 — required at the route layer
   * (defaulted to "medium" there if the caller omitted it); createEntity
   * itself does not default this, so a root caller must always resolve a
   * value before calling in, matching the spec's "never a code path that
   * writes NULL after this feature ships" invariant.
   */
  severity?: TicketSeverity | undefined;
  /**
   * Team assignment (the alternative to assignedTo), stored in `fields.team_id` whether or
   * not the entity type defines that field, and checked against this tenant's teams. A
   * `fields.team_id` value is treated the same way.
   */
  teamId?: string | undefined;
  /**
   * docs/specs/state-override.md: an explicit `currentState` on a workflow-bound create must
   * be the workflow's initial state. Set by the user-facing create route so a caller cannot
   * start a record in a later step (past every transition guard). Seeds and tests that
   * deliberately create in another step leave it off.
   */
  enforceInitialState?: boolean | undefined;
  /** Integration contract source block (migration 0192). Always stamped with the caller's registered service slug, never raw request input. */
  sourceSystem?: string | undefined;
  externalRef?: string | undefined;
  sourceUrl?: string | undefined;
  sourceVersion?: string | undefined;
  sourceRevision?: number | undefined;
  sourceUpdatedAt?: string | undefined;
};

export type UpdateEntityInput = {
  fields?: Record<string, unknown> | undefined;
  /**
   * The revision each line-items table in `fields` was read at (ADR-026 Decision 7). Required for a
   * table the write sets: missing is EXPECTED_REV_REQUIRED, stale is STALE_WRITE.
   */
  expectedRevs?: Record<string, number> | undefined;
  assignedTo?: string | null | undefined;
  /** ISO datetime string, or null to clear. Independent of workflow state/SLA. */
  dueDate?: string | null | undefined;
  currentState?: string | null | undefined;
  /** Actor performing the update — used by the audit hook. */
  actorId?: string | undefined;
  actorType?: "user" | "api_key" | "system" | undefined;
  /** Display name snapshot stored in event metadata for immutable history. */
  actorName?: string | undefined;
  /**
   * Automation-engine recursion depth (#120), set only by
   * executeSetFieldAction when this update is itself driven by an automation
   * rule. Root callers (API routes) must never set this. When present, the
   * resulting entity.assigned outbox event carries `depth + 1` so
   * apps/worker/src/automation-worker.ts can enforce MAX_DEPTH across the
   * async outbox hop instead of resetting to 0.
   */
  depth?: number | undefined;
};

export type ListEntitiesInput = {
  entityTypeId: string;
  /**
   * Sort by creation time: "asc" (oldest first, the default and the only order before #1255) or
   * "desc" (newest first). A cursor is only valid with the order it was issued for.
   */
  order?: "asc" | "desc" | undefined;
  state?: string | undefined;
  assignedTo?: string | undefined;
  /** Only records with nobody assigned (the records list's "Unassigned" filter). */
  unassigned?: boolean | undefined;
  /**
   * Non-privileged-caller scoping: matches instances where this user is
   * createdBy, assignedTo, or holds an __accessUsers ACL grant — not
   * assignedTo alone. Callers must derive this only from the authenticated
   * userId, never from a request query parameter (see
   * apps/api/src/routes/entities/list.ts's "query param cannot override
   * scope" guard) — passing it alongside `assignedTo` applies both as an AND.
   */
  scopeToUserId?: string | undefined;
  /**
   * Integration contract D3 / R2 — SQL-level ownership scope for registered
   * service callers (`service:<id>`). Matches `(source_system = sourceSlug) OR
   * (source_system IS NULL AND created_by = actorId)` so pagination cursors
   * never span or expose other callers' records.
   */
  serviceScope?:
    | {
        sourceSlug: string | null;
        actorId: string;
      }
    | undefined;
  fieldFilters?: Record<string, unknown> | undefined;
  /** docs/specs/ticket-severity-and-tags.md R6 — one or more severity levels (OR'd). */
  severity?: TicketSeverity[] | undefined;
  /**
   * docs/specs/ticket-severity-and-tags.md R6 — a single already-normalized
   * (trim+lowercase) tag substring, matched via ILIKE (revised from exact
   * match for a live type-ahead UX). Callers must normalize before passing
   * this in — see normalizeTagText. escapeLikePattern is applied downstream
   * (in engine.ts), not by the caller.
   */
  tag?: string | undefined;
  /**
   * docs/specs/ticket-severity-and-tags.md T16 (records-page Source filter,
   * converted from client-side to server-side) — "internal" means
   * originMechanism IS NULL (normal human creation), "external" means "api",
   * "redirected" means "handoff". See docs/specs/third-party-api-origin-tagging.md.
   */
  origin?: "internal" | "external" | "redirected" | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
  includeDeleted?: boolean | undefined;
  rootOnly?: boolean | undefined;
};

export type SearchEntitiesInput = {
  entityTypeId: string;
  query: string;
  limit?: number | undefined;
  cursor?: string | undefined;
};

export const BULK_MAX_ITEMS = 100;

export type BulkCreateResult = {
  created: EntityInstance[];
  errors: Array<{ index: number; fields: FieldError[] }>;
};

export type BulkUpdateResult = {
  updated: EntityInstance[];
  errors: Array<{
    index: number;
    id: string;
    code: string;
    fields?: FieldError[];
  }>;
};

export type BulkSetStateResult = {
  updatedIds: string[];
  errors: Array<{ index: number; id: string; code: string }>;
};

// Domain events written to outbox on entity create/assignment.
// Field names match EntityCreatedV1Schema / EntityAssignedV1Schema in
// packages/automation-engine/src/event-schemas.ts so the outbox poller's
// TriggerEventSchema.safeParse() succeeds without transformation. Defined
// locally (not imported from automation-engine) because entity-engine may
// only depend on db — automation-engine already depends on entity-engine, so
// the reverse import would be a cycle.
//
// MUST MATCH packages/automation-engine/src/event-schemas.ts's
// EntityCreatedV1Schema / EntityAssignedV1Schema — nothing enforces this at
// compile time. If that schema gains a required field, update these
// interfaces too, or entity.created/entity.assigned outbox rows will start
// failing TriggerEventSchema.safeParse() in production and every rule
// triggered by them will silently stop firing (see the drift-detection
// assertion in apps/api/tests/isolation/entity-created-trigger.isolation.test.ts).
export interface EntityCreatedEvent {
  eventType: "entity.created";
  version: 1;
  tenantId: string;
  instanceId: string;
  entityTypeId: string;
  fields: Record<string, unknown>;
  createdBy: string | null;
  // In-process recursion depth, set only when this creation was driven by
  // the automation engine's create_entity action (#218) — see createEntity's
  // `depth` input. Absent means depth 0 (a root-triggered creation).
  depth?: number;
}

export interface EntityAssignedEvent {
  eventType: "entity.assigned";
  version: 1;
  tenantId: string;
  instanceId: string;
  entityTypeId: string;
  assigneeId: string;
  assignedBy: string | null;
  // In-process recursion depth, set only when this update was driven by the
  // automation engine's set_field action (#120) — see updateEntity's `depth`
  // input. Absent means depth 0 (a root-triggered assignment).
  depth?: number;
}

// Fires alongside entity.assigned whenever a ticket's assignedTo changes away
// from a real, previously-assigned user — notifies the user who LOST the
// assignment, distinct wording/audience from entity.assigned's "you were
// assigned" (which only ever notifies the new assignee). Never fires on a
// first-time assignment (previousAssigneeId is always non-null by
// construction — see updateEntity/bulkUpdateEntities' emission guard).
export interface EntityUnassignedEvent {
  eventType: "entity.unassigned";
  version: 1;
  tenantId: string;
  instanceId: string;
  entityTypeId: string;
  previousAssigneeId: string;
  actorId: string | null;
  depth?: number;
}

// Internal scheduling marker consumed only by
// apps/worker/src/due-date-scheduler.ts — NOT an automation trigger, so it
// must never be added to apps/worker/src/outbox-poller.ts's allowlist (see
// that file's comment on the workflow.sla_scheduled bug class this mirrors).
export interface EntityDueDateScheduledEvent {
  eventType: "entity.due_date_scheduled";
  version: 1;
  tenantId: string;
  instanceId: string;
  entityTypeId: string;
  dueDate: string;
}
