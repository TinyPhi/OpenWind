import type { TransitionOutcome } from "./transition-outcome.js";

export interface WorkflowDefinition {
  id: string;
  tenantId: string | null;
  entityTypeId: string;
  name: string;
  initialState: string;
  isActive: boolean;
  /** Zitadel user ID of the workflow's creator. Immutable; always an implicit workflow admin. */
  createdBy: string | null;
  /** Zitadel user IDs of the designated workflow admins (includes creator). Empty array = unassigned. */
  assignedTo: string[];
  /** Max parent→child chain depth. 0 = children disabled. Default 1. */
  maxChildDepth: number;
  /** Max direct children per parent. Default 10. */
  maxChildrenPerParent: number;
  /**
   * ADR-012 Phase C, spec R5 — governs whether an API-submitted @mention of
   * someone with workflow-but-not-ticket access auto-grants read-only access
   * (true) or creates an access-request instead (false, default).
   */
  allowAutoGrantOnMention: boolean;
  /**
   * Whether an admin may move a record to any step of this workflow through the recorded,
   * reasoned override (docs/specs/state-override.md). Off by default.
   */
  allowStateOverride: boolean;
  /** Integration contract D2 / R3 / V2 — declared source-owned copied field names (read-only in OpenWind). */
  copiedFields: string[];
  createdAt: Date;
}

export interface WorkflowState {
  id: string;
  workflowId: string;
  name: string;
  label: string;
  color: string | null;
  isTerminal: boolean;
  slaHours: number | null;
  sortOrder: number;
}

export interface WorkflowTransition {
  id: string;
  workflowId: string;
  fromState: string;
  toState: string;
  label: string | null;
  allowedRoles: string[];
  conditions: TransitionConditionTree | null;
  requiresComment: boolean;
  requiresFields: string[];
  servicePermitted: boolean;
  outcome: TransitionOutcome | null;
  deciding: boolean;
  servicePermittedClearedAt?: Date | null | undefined;
  servicePermittedClearedBy?: string | null | undefined;
  sortOrder: number;
}

export interface WorkflowEvent {
  id: string;
  instanceId: string;
  workflowId: string;
  fromState: string | null;
  toState: string;
  triggeredBy: "user" | "automation" | "api" | "system";
  actorId: string | null;
  comment: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
  /**
   * docs/specs/third-party-api-origin-tagging.md. Set together or not at
   * all (migration 0091's DB CHECK). Null/null/null means normal human,
   * in-app creation (no origin tag) -- covers both comment events (R3) and
   * every other timeline entry (R5), since comments are workflow_events
   * rows, not a separate table.
   */
  originMechanism: "api" | "handoff" | null;
  originOidcClientId: string | null;
  originPerformerUserId: string | null;
  // Identity of the executeTransition call that produced this event,
  // generated fresh each call — not persisted on workflow_events itself, so
  // historical rows read back via getWorkflowEventLog don't have one.
  // Always set on executeTransition's own return value. On the
  // idempotency-key short-circuit path (existing event, no new outbox row
  // written) it's a fresh value with no meaning to any consumer, since
  // nothing reads it off a replay. See engine.ts's executeTransition and
  // issue #143.
  transitionEventId?: string;
  /** True when the state was set by the recorded override, not a guarded transition. */
  override?: true;
}

// Condition tree — evaluated against entity field values
export type ConditionTree =
  | { op: "and"; children: ConditionTree[] }
  | { op: "or"; children: ConditionTree[] }
  | { op: "not"; child: ConditionTree }
  | FieldCondition;

/**
 * Segregation-of-duties rules (docs/specs/segregation-of-duties.md). Unlike FieldCondition
 * they look at WHO is acting, not at the entity's fields, so they only make sense on a
 * workflow transition: automation rules share ConditionTree and deliberately cannot use them.
 * Every actor rule fails closed -- an unidentified actor satisfies none of them -- and none may
 * sit under `not`, which would turn that refusal into a pass.
 */
export type ActorCondition =
  /** The actor is not the user who created the record ("the requester cannot approve"). */
  | { op: "actor_not_creator" }
  /**
   * The actor is the user who created the record ("only the requester may withdraw it").
   * Use this, never `not` around actor_not_creator: actor rules cannot sit under `not`.
   */
  | { op: "actor_is_creator" }
  /**
   * The actor is the user the record is assigned to ("only the assignee may start or submit it").
   * An unassigned record satisfies it for nobody. Use this, never `not` around a rule that means
   * "anyone but the assignee": actor rules cannot sit under `not`.
   */
  | { op: "actor_is_assignee" }
  /**
   * The actor has not already acted on this instance ("each stage needs a different person").
   * With `states`, only earlier transitions that left one of those states count.
   */
  | { op: "actor_not_prior_actor"; states?: string[] | undefined };

/** ConditionTree plus the actor rules; what a workflow transition's `conditions` may hold. */
export type TransitionConditionTree =
  | { op: "and"; children: TransitionConditionTree[] }
  | { op: "or"; children: TransitionConditionTree[] }
  | { op: "not"; child: TransitionConditionTree }
  | FieldCondition
  | ActorCondition;

/** What the actor rules are evaluated against; loaded inside the transition lock. */
/**
 * Why a person cannot take a transition (ADR-033 Decision 2). The same codes appear in the
 * next-steps answer and in the engine's refusals, so a client never has to guess. A code always
 * describes the caller: `CREATOR_RULE` means the creator rule is what stands in this caller's way.
 */
export const TRANSITION_REASON_CODES = [
  "ROLE_MISSING",
  "CREATOR_RULE",
  "ASSIGNEE_RULE",
  "PRIOR_ACTOR_RULE",
  "CONDITION_NOT_MET",
  "SERVICE_NOT_PERMITTED",
  "SERVICE_NOT_PERMITTED_TERMINAL",
] as const;

export type TransitionReasonCode = (typeof TRANSITION_REASON_CODES)[number];

export interface ActorContext {
  /** The acting user, or null when unidentified (automation, system). */
  actorId: string | null;
  /** The user who created the record, or null if it was not created by a user. */
  createdBy: string | null;
  /** The user the record is assigned to, or null when it is unassigned. */
  assignedTo: string | null;
  /** Integration contract D3: work item's source_system slug, when source-linked. */
  sourceSystem?: string | null;
  /** Integration contract D3: calling service's active source_slug (loaded only for service actors). */
  actorSourceSlug?: string | null;
  /**
   * Users who already performed a transition on this instance, with the state each one left.
   * Undefined when the context was not loaded, which fails any rule that needs it.
   */
  priorActors?: ReadonlyArray<{ actorId: string; fromState: string }>;
}

export interface FieldCondition {
  op:
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "contains"
    | "in"
    | "empty"
    | "not_empty";
  field: string;
  value?: unknown;
}

export interface TransitionRequest {
  instanceId: string;
  transitionId: string;
  actorId?: string;
  actorRoles?: string[];
  comment?: string;
  idempotencyKey?: string;
  triggeredBy?: "user" | "automation" | "api" | "system";
  metadata?: Record<string, unknown>;
  // Automation recursion depth this transition was triggered at. Stamped onto
  // the outbox event so the automation worker resumes MAX_DEPTH counting from
  // here instead of resetting to 0 — see issue #120.
  depth?: number;
  /**
   * True on a stack that stores uploads without scanning them (SKIP_AV_SCAN). Only then does an
   * `unscanned` file fill a required file field (ADR-033 Decision 4). The engine never reads the
   * environment itself, so every caller says, and the type checker finds a caller that does not.
   */
  skipAvScan: boolean;
}

export interface StateOverrideRequest {
  instanceId: string;
  /** The step to move the record to. */
  state: string;
  /** Why. Recorded on the event and the admin audit entry. */
  reason: string;
  actorId: string;
  actorRoles: string[];
}

export const OVERRIDE_REASON_MIN_LENGTH = 10;
export const OVERRIDE_REASON_MAX_LENGTH = 1000;

export interface WorkflowFull extends WorkflowDefinition {
  states: WorkflowState[];
  transitions: WorkflowTransition[];
}

export type CreateWorkflowInput = {
  entityTypeId: string;
  name: string;
  initialState: string;
};

export type UpdateWorkflowInput = {
  isActive?: boolean | undefined;
  assignedTo?: string[] | undefined;
  maxChildDepth?: number | null | undefined;
  maxChildrenPerParent?: number | null | undefined;
  /** Must name an existing, non-terminal state on this workflow — see
   * updateWorkflow's validation and addWorkflowState's auto-heal. */
  initialState?: string | undefined;
  allowAutoGrantOnMention?: boolean | undefined;
  allowStateOverride?: boolean | undefined;
  copiedFields?: string[] | undefined;
};

// Caller identity for per-workflow authorization checks (see authorization.ts).
// isGlobalAdmin bypasses all per-workflow ownership checks.
export type WorkflowCaller = {
  userId: string;
  isGlobalAdmin: boolean;
};

export type CreateWorkflowStateInput = {
  name: string;
  label: string;
  color?: string | undefined;
  isTerminal?: boolean | undefined;
  slaHours?: number | null | undefined;
  sortOrder?: number | undefined;
};

export type UpdateWorkflowStateInput = {
  name?: string | undefined;
  label?: string | undefined;
  color?: string | undefined;
  isTerminal?: boolean | undefined;
  slaHours?: number | null | undefined;
  sortOrder?: number | undefined;
};

export type CreateWorkflowTransitionInput = {
  fromState: string;
  toState: string;
  label?: string | undefined;
  allowedRoles?: string[] | undefined;
  conditions?: TransitionConditionTree | null | undefined;
  requiresComment?: boolean | undefined;
  requiresFields?: string[] | undefined;
  servicePermitted?: boolean | undefined;
  outcome?: TransitionOutcome | null | undefined;
};

export type UpdateWorkflowTransitionInput = {
  label?: string | undefined;
  allowedRoles?: string[] | undefined;
  conditions?: TransitionConditionTree | null | undefined;
  requiresComment?: boolean | undefined;
  requiresFields?: string[] | undefined;
  servicePermitted?: boolean | undefined;
  outcome?: TransitionOutcome | null | undefined;
};

// Domain event written to outbox on successful transition
export interface WorkflowTransitionedEvent {
  eventType: "workflow.transitioned";
  version: 1;
  tenantId: string;
  instanceId: string;
  entityTypeId: string;
  workflowId: string;
  fromState: string | null;
  toState: string;
  triggeredBy: string;
  actorId: string | null;
  occurredAt: string;
  depth?: number;
  // See WorkflowEvent.transitionEventId — carried into the outbox payload so
  // the async worker path and the sync in-process automation path can agree
  // on which transition this is, for exactly-once rule execution (#143).
  transitionEventId?: string;
  /** ID of the persisted workflow_events row for comment/metadata lookup. */
  workflowEventId?: string;
  /** Transition outcomes (#1592, R2): declared outcome when the transition ran, if any. */
  outcome?: TransitionOutcome;
}

// Domain event written to outbox when an SLA timer breaches.
// Field names match WorkflowSlaBreachedV1Schema in packages/automation-engine
// so the outbox poller's TriggerEventSchema.safeParse() succeeds without transformation.
export interface WorkflowSlaBreachedEvent {
  eventType: "workflow.sla_breached";
  version: 1;
  tenantId: string;
  instanceId: string;
  entityTypeId: string;
  workflowId: string;
  state: string;
  slaHours: number;
  breachedAt: string;
  /** Scheduled SLA due timestamp (ISO 8601). */
  dueAt?: string;
}

// ── The next-steps answer (ADR-033) ───────────────────────────────────────────

export type NextStepStatus = "ready" | "needs_input" | "blocked";

export interface NextStepRequirement {
  kind: "field" | "comment";
  name?: string;
  label?: string;
  fieldType?: string;
  satisfied: boolean;
  /** A file is uploaded but still being scanned: a requirement that fixes itself, not a block. */
  waitingForScan?: boolean;
}

/** A step the caller's role can take. A step it cannot take is never listed (ADR-033 Decision 3). */
export interface NextStep {
  transitionId: string;
  label: string | null;
  toState: string;
  status: NextStepStatus;
  requirements: NextStepRequirement[];
  blockedBy: Array<{ code: TransitionReasonCode }>;
}

export interface NextStepsAnswer {
  state: { name: string; label: string; isFinal: boolean };
  steps: NextStep[];
  /** Null when the state is final. */
  waitingOn: {
    /** The roles that can act: shown only to a caller who can take a step, else null. */
    roles: string[] | null;
    /** True when some step has no role restriction. */
    anyone: boolean;
    /** The record's assignee: shown only to a caller who can take a step. */
    assigneeUserId: string | null;
    /** True when a step exists that this caller's role cannot take: "waiting on someone else". */
    someoneElse: boolean;
  } | null;
}

export interface NextStepsCaller {
  actorId: string | null | undefined;
  roles: string[];
  /** Fields this caller cannot read. A condition that reads one has one fixed answer (V7). */
  unreadableFields?: ReadonlySet<string>;
  /** See `TransitionRequest.skipAvScan`: the caller says, the engine never reads the environment. */
  skipAvScan: boolean;
}
