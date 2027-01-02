import { isDeepStrictEqual } from "node:util";
import {
  eq,
  and,
  asc,
  desc,
  isNull,
  or,
  inArray,
  sql,
  notExists,
} from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import {
  entityInstances,
  entityTypes,
  entityFields,
  workflows,
  workflowStates,
  workflowTransitions,
  workflowEvents,
  entityRelations,
  entityInstanceTags,
  outboxEvents,
  isUniqueViolation,
} from "@platform/db";
import { logger } from "@platform/logger";
import { lockStateForEntry } from "./state-locks.js";
import {
  lockedWorkflowIds,
  isStateWriteLocked,
  childStateWriteReachesLockedStep,
  workflowHasStateNamed,
} from "./state-write-lock.js";
import type {
  EntityInstance,
  EntityType,
  EntityField,
  CreateEntityInput,
  UpdateEntityInput,
  ListEntitiesInput,
  BulkCreateResult,
  BulkUpdateResult,
  BulkSetStateResult,
  EntityCreatedEvent,
  EntityAssignedEvent,
  EntityUnassignedEvent,
  EntityDueDateScheduledEvent,
  FieldSensitivity,
} from "./types.js";
import type { TicketSeverity, EntityInstanceTag } from "./severity-and-tags.js";
import {
  normalizeTagText,
  TAG_TEXT_MAX_LENGTH,
  DEFAULT_TICKET_SEVERITY,
  escapeLikePattern,
} from "./severity-and-tags.js";
import {
  encodeCursor,
  decodeCursor,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from "./pagination.js";
import type { CursorPage } from "./pagination.js";
import { EntityError, ValidationError } from "./errors.js";
import type { FieldError } from "./errors.js";
import {
  getValidationSchema,
  invalidateSchemaCache,
  transformZodErrors,
  applyFormulaFields,
  validateEntityRefs,
  validateUserRefs,
  isReservedFieldName,
  validateReservedFieldNames,
} from "./validation/index.js";
import {
  resolveLookupFields,
  resolveLookupFieldsBatch,
} from "./lookup-resolver.js";
import { fireEntityAuditHook } from "./audit-hook.js";
import { assertFieldCapacity } from "./field-limits.js";
import type { AuditFieldSensitivity } from "./audit-hook.js";
import { getParentId } from "./child-relations.js";
import {
  checkMandatoryFields,
  checkMandatoryFieldsOnUpdate,
} from "./mandatory-fields.js";
import {
  assertTeamInTenant,
  assertWorkflowMatchesType,
  entityTypeHasWorkflow,
} from "./mandatory-refs.js";
import { redactFields, buildSensitivityMap } from "./redact.js";
import {
  bulkLineItemErrors,
  bumpWrittenRevisions,
  lineItemFields,
  lineItemsAuditSnapshots,
  lineItemsSummaryView,
  prepareLineItemsOnCreate,
  prepareLineItemsOnUpdate,
  shapeLineItemsForRead,
} from "./line-items-wiring.js";
import { REVISION_KEY, parseLineItemsConfig } from "./line-items-field.js";
import { isLineItemsEnabledForTenant } from "./tenant-capabilities.js";

type EntityValidator = (
  fields: Record<string, unknown>,
  mode: "create" | "update",
) => FieldError[];

const crossFieldValidators = new Map<string, EntityValidator[]>();

// Child tickets inherit their parent's workflowId, so they're validated against this
// fixed set rather than the parent's full workflow_states (#185).
const CHILD_TICKET_STATES: readonly string[] = [
  "open",
  "in-progress",
  "closed",
];

/** @internal exported for child-relations.ts — not part of the package's public API */
export function buildEntityCreatedPayload(
  tenantId: string,
  instanceId: string,
  entityTypeId: string,
  fields: Record<string, unknown>,
  createdBy: string | null,
  depth?: number,
): EntityCreatedEvent {
  return {
    eventType: "entity.created",
    version: 1,
    tenantId,
    instanceId,
    entityTypeId,
    fields,
    createdBy,
    // depth + 1 for the guard, mirroring buildEntityAssignedPayload's
    // convention — only set when this creation was itself driven by an
    // automation rule (#120/#218).
    ...(depth !== undefined && { depth: depth + 1 }),
  };
}

export function buildEntityAssignedPayload(
  tenantId: string,
  instanceId: string,
  entityTypeId: string,
  assigneeId: string,
  assignedBy: string | null,
  depth?: number,
): EntityAssignedEvent {
  return {
    eventType: "entity.assigned",
    version: 1,
    tenantId,
    instanceId,
    entityTypeId,
    assigneeId,
    assignedBy,
    // depth + 1 for the guard, mirroring the transition action's convention
    // (packages/automation-engine/src/actions/transition.ts) — only set when
    // this assignment was itself driven by an automation rule (#120).
    ...(depth !== undefined && { depth: depth + 1 }),
  };
}

export function buildEntityUnassignedPayload(
  tenantId: string,
  instanceId: string,
  entityTypeId: string,
  previousAssigneeId: string,
  actorId: string | null,
  depth?: number,
): EntityUnassignedEvent {
  return {
    eventType: "entity.unassigned",
    version: 1,
    tenantId,
    instanceId,
    entityTypeId,
    previousAssigneeId,
    actorId,
    ...(depth !== undefined && { depth: depth + 1 }),
  };
}

export function buildEntityDueDateScheduledPayload(
  tenantId: string,
  instanceId: string,
  entityTypeId: string,
  dueDate: Date,
): EntityDueDateScheduledEvent {
  return {
    eventType: "entity.due_date_scheduled",
    version: 1,
    tenantId,
    instanceId,
    entityTypeId,
    dueDate: dueDate.toISOString(),
  };
}

// Reschedule/cancel semantics for due_date (docs/specs/due-date.md R5): any
// change to due_date — including clearing it — supersedes a still-pending
// `entity.due_date_scheduled` outbox row before a fresh one (if any) is
// written, so due-date-scheduler.ts never enqueues a stale fire time. Callers
// must run this inside the same transaction as the entity_instances write
// that changed due_date, mirroring the assignedTo outbox pattern above.
// Exported for the paths that write a due date outside this file: a sub-ticket on
// create (child-relations.ts) and a restore (archive.ts).
export async function rescheduleDueDate(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
  entityTypeId: string,
  oldDueDate: Date | null,
  newDueDate: Date | null,
): Promise<void> {
  const oldTime = oldDueDate?.getTime() ?? null;
  const newTime = newDueDate?.getTime() ?? null;
  if (oldTime === newTime) return;

  await db.execute(sql`
    UPDATE outbox_events
    SET delivered_at = now()
    WHERE delivered_at IS NULL
      AND event_type = 'entity.due_date_scheduled'
      AND tenant_id = ${tenantId}
      AND payload ->> 'instanceId' = ${instanceId}
  `);

  if (newDueDate !== null) {
    await db.insert(outboxEvents).values({
      tenantId,
      eventType: "entity.due_date_scheduled",
      version: 1,
      payload: buildEntityDueDateScheduledPayload(
        tenantId,
        instanceId,
        entityTypeId,
        newDueDate,
      ),
    });
  }
}

// Consistent "who assigned this" fallback for entity.assigned events: prefer
// the explicit actor, then the record's creator, before giving up on null.
// Previously computed ad hoc and inconsistently at each of the 6 call sites
// (createEntity/updateEntity x2/bulkCreateEntities/bulkUpdateEntities x2) —
// found during review, one call site dropped actorId entirely.
export function resolveAssignedBy(
  actorId: string | undefined,
  createdBy: string | null,
): string | null {
  return actorId ?? createdBy ?? null;
}

export function registerValidator(
  entityTypeName: string,
  validator: EntityValidator,
): void {
  const existing = crossFieldValidators.get(entityTypeName) ?? [];
  crossFieldValidators.set(entityTypeName, [...existing, validator]);
}

// SLA dates only make sense measured from when the ticket started the
// clock — a dueDate at or before createdAt would report the SLA as already
// breached the moment the ticket exists.
function validateDueDateAfterCreation(
  dueDate: string,
  createdAt: Date,
): FieldError[] {
  if (new Date(dueDate) <= createdAt) {
    return [
      {
        field: "dueDate",
        code: "invalid",
        message: "dueDate must be after the entity's created date",
      },
    ];
  }
  return [];
}

// How far in the past a new entity's dueDate may be before it is refused. On
// create there is no stored createdAt yet, only this process's clock at
// validation time, which runs after auth, pool wait and tenant setup and may
// be skewed from the caller's clock. Without a margin, a dueDate a few
// seconds out could arrive already "past" and be refused. 15s covers
// NTP-synced clock skew (typically well under 5s) plus request latency,
// without letting a ticket start with its SLA clock visibly in the past.
const CREATE_DUE_DATE_GRACE_MS = 15_000;

// A due date more than this far in the past is never scheduled on create, and the worker's
// scheduler drops a row this late as stale. One value, so the two cannot drift apart
// (docs/specs/due-date.md R4).
export const STALE_DUE_DATE_THRESHOLD_MS = 48 * 60 * 60 * 1000;

// Create-path counterpart of validateDueDateAfterCreation: the entity is
// being created now, so "after creation" means "not in the past", with the
// grace margin above.
// Direct step writes on a locked workflow are refused for every record; a child ticket is also
// refused when its fixed list would land on one of the workflow's own steps.
async function assertDirectStateWriteAllowed(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
  existing: { workflowId: string | null; currentState: string },
  to: string,
  isChildTicket: boolean,
): Promise<void> {
  if (!existing.workflowId || to === existing.currentState) return;
  const refused = isChildTicket
    ? await childStateWriteReachesLockedStep(
        db,
        tenantId,
        existing.workflowId,
        to,
      )
    : await isStateWriteLocked(db, tenantId, existing.workflowId);
  if (refused) {
    throw new EntityError("STATE_CHANGE_NOT_ALLOWED", {
      instanceId,
      from: existing.currentState,
      to,
    });
  }
}

function validateDueDateOnCreate(dueDate: string): FieldError[] {
  if (new Date(dueDate).getTime() < Date.now() - CREATE_DUE_DATE_GRACE_MS) {
    return [
      {
        field: "dueDate",
        code: "invalid",
        message: "dueDate must not be in the past",
      },
    ];
  }
  return [];
}

// An edit that changes the due date must not move it into the past; an overdue ticket keeps
// its untouched date (docs/specs/mandatory-ticket-fields.md R3/R5).
function validateDueDateEdit(
  dueDate: string,
  existing: { createdAt: Date; dueDate: Date | null },
): FieldError[] {
  const after = validateDueDateAfterCreation(dueDate, existing.createdAt);
  if (after.length > 0) return after;
  if (existing.dueDate?.getTime() === new Date(dueDate).getTime()) return [];
  return validateDueDateOnCreate(dueDate);
}

// No edit may remove a mandatory value a workflow record had (spec R5); logs or throws per
// the mandatory-fields mode.
function checkEditKeepsMandatoryValues(
  tenantId: string,
  existing: typeof entityInstances.$inferSelect,
  nextTitle: unknown,
  nextDueDate: Date | null | undefined,
  path: string,
): void {
  if (!existing.workflowId) return;
  const fields = existing.fields as Record<string, unknown>;
  checkMandatoryFieldsOnUpdate(
    {
      title: fields["title"],
      dueDate: existing.dueDate,
      remark: existing.remark,
      severity: existing.severity,
    },
    {
      title: nextTitle,
      dueDate: nextDueDate === undefined ? existing.dueDate : nextDueDate,
      remark: existing.remark,
      severity: existing.severity,
    },
    { tenantId, entityTypeId: existing.entityTypeId, path },
  );
}

export async function createEntity(
  db: DbOrTx,
  tenantId: string,
  input: CreateEntityInput,
): Promise<EntityInstance> {
  const entityType = await loadEntityType(db, input.entityTypeId, tenantId);

  try {
    validateReservedFieldNames(input.fields);
  } catch (err) {
    if (err instanceof ValidationError) {
      logger.warn(
        {
          tenantId,
          entityTypeId: input.entityTypeId,
          actorId: input.actorId ?? input.createdBy,
          reservedFields: err.fields.map((f) => f.field),
        },
        "Security: attempt to write reserved internal field blocked",
      );
    }
    throw err;
  }

  const schema = await getValidationSchema(
    db,
    input.entityTypeId,
    tenantId,
    "create",
  );
  const result = schema.safeParse(input.fields, { reportInput: true });

  if (!result.success) {
    throw new ValidationError(transformZodErrors(result.error));
  }

  const crossErrors = runCrossFieldValidators(
    entityType.name,
    result.data as Record<string, unknown>,
    "create",
  );
  if (crossErrors.length > 0) throw new ValidationError(crossErrors);

  const allFields = await loadEntityFields(db, input.entityTypeId, tenantId);

  // Cross-tenant reference guards: entity_ref and user_ref values must resolve
  // to resources owned by this tenant.  Runs after Zod (values are valid UUIDs)
  // but before INSERT.
  const [refErrors, userRefErrors] = await Promise.all([
    validateEntityRefs(
      db,
      tenantId,
      result.data as Record<string, unknown>,
      allFields,
    ),
    validateUserRefs(
      db,
      tenantId,
      result.data as Record<string, unknown>,
      allFields,
    ),
  ]);
  const allRefErrors = [...refErrors, ...userRefErrors];
  if (allRefErrors.length > 0) throw new ValidationError(allRefErrors);

  if (input.dueDate) {
    const dueDateErrors = validateDueDateOnCreate(input.dueDate);
    if (dueDateErrors.length > 0) throw new ValidationError(dueDateErrors);
  }

  const fieldsWithFormulas = await applyFormulaFields(
    allFields,
    result.data as Record<string, unknown>,
  );

  // An explicit team assignment survives whether or not the type defines a team_id field
  // (the type schema strips unknown keys, which silently dropped it on helpdesk tickets),
  // and must name one of this tenant's teams. A team_id sent inside `fields` is treated as
  // before -- kept only where the type defines it -- so no caller can route a ticket to a
  // team through the fields bag.
  if (input.teamId) {
    await assertTeamInTenant(db, tenantId, input.teamId);
    fieldsWithFormulas["team_id"] = input.teamId;
  }
  if (input.workflowId) {
    await assertWorkflowMatchesType(
      db,
      tenantId,
      input.workflowId,
      input.entityTypeId,
    );
  }
  if (
    input.workflowId ||
    (await entityTypeHasWorkflow(db, tenantId, input.entityTypeId))
  ) {
    checkMandatoryFields(
      {
        title: fieldsWithFormulas["title"],
        dueDate: input.dueDate,
        remark: input.remark,
        severity: input.severity,
      },
      { tenantId, entityTypeId: input.entityTypeId, path: "createEntity" },
    );
  }

  let currentState = input.currentState;
  if (input.workflowId) {
    const states = await db
      .select({ name: workflowStates.name })
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.workflowId, input.workflowId),
          eq(workflowStates.tenantId, tenantId),
        ),
      );
    const validStates = states.map((s) => s.name);
    if (currentState) {
      if (!validStates.includes(currentState)) {
        throw new ValidationError([
          {
            field: "currentState",
            code: "invalid",
            message: `Invalid state '${currentState}' for the selected workflow. Valid states are: ${validStates.join(", ")}`,
          },
        ]);
      }
      if (input.enforceInitialState) {
        const initial = await resolveInitialState(
          db,
          tenantId,
          input.workflowId,
        );
        const expected = validStates.includes(initial)
          ? initial
          : (validStates[0] ?? "initial");
        if (
          currentState !== expected &&
          (await isStateWriteLocked(db, tenantId, input.workflowId))
        ) {
          throw new EntityError("STATE_CHANGE_NOT_ALLOWED", {
            workflowId: input.workflowId,
            requested: currentState,
            initial: expected,
          });
        }
      }
    } else {
      const resolved = await resolveInitialState(
        db,
        tenantId,
        input.workflowId,
      );
      // If the workflow's initialState is stale (state was deleted), fall back
      // to the first defined state rather than inserting an invalid value.
      currentState = validStates.includes(resolved)
        ? resolved
        : (validStates[0] ?? "initial");
    }
  } else {
    currentState = currentState ?? "initial";
  }

  if (
    input.workflowId &&
    currentState !== "initial" &&
    !(await lockStateForEntry(db, tenantId, input.workflowId, currentState))
  ) {
    throw new ValidationError([
      {
        field: "currentState",
        code: "invalid",
        message: `State '${currentState}' was just removed from the workflow`,
      },
    ]);
  }

  // Line-items tables: validated, given row ids and a first revision (ADR-026). A no-op for a type
  // with no such field.
  const lineItemsWrite = prepareLineItemsOnCreate(
    allFields,
    fieldsWithFormulas,
  );
  const storedFields = lineItemsWrite.fields;

  const [row] = await db
    .insert(entityInstances)
    .values({
      entityTypeId: input.entityTypeId,
      tenantId,
      workflowId: input.workflowId ?? null,
      currentState,
      fields: storedFields,
      createdBy: input.createdBy ?? null,
      assignedTo: input.assignedTo ?? null,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
      remark: input.remark ?? null,
      originMechanism: input.originMechanism ?? null,
      originOidcClientId: input.originOidcClientId ?? null,
      originPerformerUserId: input.originPerformerUserId ?? null,
      severity: input.severity ?? null,
      sourceSystem: input.sourceSystem ?? null,
      externalRef: input.externalRef ?? null,
      sourceUrl: input.sourceUrl ?? null,
      sourceVersion: input.sourceVersion ?? null,
      sourceRevision: input.sourceRevision ?? null,
      sourceUpdatedAt: input.sourceUpdatedAt
        ? new Date(input.sourceUpdatedAt)
        : null,
    })
    .returning();

  if (!row) throw new EntityError("ENTITY_NOT_FOUND");

  if (row.dueDate !== null) {
    await rescheduleDueDate(
      db,
      tenantId,
      row.id,
      row.entityTypeId,
      null,
      row.dueDate,
    );
  }

  // Field values are redacted before leaving the entity engine's field-level
  // access boundary — both workflow_events.metadata (agent-facing audit trail)
  // and outbox_events (feeds automation actions, e.g. webhook, that can
  // forward the payload to external URLs) get the same "[REDACTED]"
  // treatment admin_audit_log already applies, via redactFields/buildSensitivityMap.
  const creationSensitivity = buildSensitivityMap(allFields);
  // Events, the outbox and the audit entry carry a summary of a line-items table, never its rows.
  const redactedFieldsForEvents = redactFields(
    lineItemsSummaryView(allFields, storedFields),
    creationSensitivity,
  );

  if (row.workflowId) {
    await db.insert(workflowEvents).values({
      tenantId,
      instanceId: row.id,
      workflowId: row.workflowId,
      fromState: null,
      toState: row.currentState,
      // Was hardcoded "user" regardless of who/what actually created the
      // record -- ported from the sibling AuthNexus fork's same-day fix: a
      // third-party API-created ticket's own creation history entry showed
      // as if a human had created it, and (see origin fields below) carried
      // no app/person attribution at all, unlike every other API-originated
      // event on the same ticket. workflow_events.triggered_by's canonical
      // vocabulary (user|automation|api|system) is distinct from actorType's
      // (user|api_key|system) -- "api_key" is never a valid triggered_by
      // value, so it's mapped to "api" here (matching child-relations.ts's
      // identical mapping for sub-ticket creation).
      triggeredBy:
        input.actorType === "api_key" || input.actorType === "service"
          ? "api"
          : (input.actorType ??
            (input.createdBy !== undefined ? "user" : "system")),
      actorId: input.actorId ?? input.createdBy ?? null,
      comment: "Record created",
      // A service key's create names the service and the key id, as a
      // sub-ticket's and a comment's events do (#1473). Spread first, so it
      // cannot override the event's own keys.
      metadata: {
        ...(input.actorType === "service" && {
          ...input.auditMetadata,
          actorType: "service",
        }),
        type: "create",
        fields: redactedFieldsForEvents,
        actorName: input.actorName ?? null,
      },
      // Mirrors the identical fields already written to entity_instances a
      // few lines above -- previously omitted here entirely, so the create
      // event's own OriginTag never had anything to render from.
      originMechanism: input.originMechanism ?? null,
      originOidcClientId: input.originOidcClientId ?? null,
      originPerformerUserId: input.originPerformerUserId ?? null,
    });
  }

  // Outbox events for automation triggers (#126). depth is threaded through
  // (#218) so a self-triggering create_entity automation rule trips
  // MAX_DEPTH on the outbox hop instead of silently resuming at depth 0.
  const outboxRows: Array<EntityCreatedEvent | EntityAssignedEvent> = [
    buildEntityCreatedPayload(
      tenantId,
      row.id,
      row.entityTypeId,
      redactedFieldsForEvents,
      row.createdBy,
      input.depth,
    ),
  ];
  if (row.assignedTo !== null) {
    outboxRows.push(
      buildEntityAssignedPayload(
        tenantId,
        row.id,
        row.entityTypeId,
        row.assignedTo,
        resolveAssignedBy(input.actorId, row.createdBy),
        input.depth,
      ),
    );
  }
  await db.insert(outboxEvents).values(
    outboxRows.map((payload) => ({
      tenantId,
      eventType: payload.eventType,
      version: 1,
      payload,
    })),
  );

  logger.info(
    {
      tenantId,
      entityTypeId: input.entityTypeId,
      instanceId: row.id,
      actorId: input.createdBy,
    },
    "Entity created",
  );

  await fireEntityAuditHook({
    db,
    tenantId,
    actorId: input.actorId ?? input.createdBy ?? "system",
    actorType:
      input.actorType ?? (input.createdBy !== undefined ? "user" : "system"),
    actingPersonId: input.actingPersonId,
    metadata: input.auditMetadata,
    resourceType: entityType.name,
    resourceId: row.id,
    action: "created",
    beforeSnapshot: null,
    afterSnapshot: lineItemsAuditSnapshots(
      allFields,
      null,
      row.fields as Record<string, unknown>,
    ).after,
    entityFields: allFields.map((f) => ({
      name: f.name,
      sensitivity: f.sensitivity,
    })),
  });

  const created = rowToInstance(row);
  created.fields = shapeLineItemsForRead(allFields, created.fields, "get");
  return created;
}

export async function getEntity(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
): Promise<EntityInstance> {
  const [row] = await db
    .select()
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
      ),
    )
    .limit(1);

  if (!row) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

  // Recompute computed fields on read: lookups first, then formulas
  // (formulas may reference lookup-resolved values)
  const allFields = await loadEntityFields(db, row.entityTypeId, tenantId);
  const fieldsWithLookups = await resolveLookupFields(
    db,
    tenantId,
    row.id,
    allFields,
    row.fields as Record<string, unknown>,
  );
  const fieldsWithFormulas = await applyFormulaFields(
    allFields,
    fieldsWithLookups,
  );

  const instanceWithFormulas = rowToInstance(row);
  instanceWithFormulas.fields = shapeLineItemsForRead(
    allFields,
    fieldsWithFormulas,
    "get",
  );
  return instanceWithFormulas;
}

export async function updateEntity(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
  input: UpdateEntityInput,
): Promise<EntityInstance> {
  const existingQuery = db
    .select()
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
      ),
    )
    .limit(1);
  // A write of fields rewrites the whole column from this read, so the row is locked first: another
  // writer's change to any key, a line-items table above all, can no longer be silently undone by a
  // write that sets no table (which would also roll its revision back). Without a transaction the
  // lock is released at once, as before.
  const [existing] = await (input.fields !== undefined
    ? existingQuery.for("update")
    : existingQuery);

  if (!existing) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

  if (input.fields !== undefined) {
    try {
      validateReservedFieldNames(input.fields);
    } catch (err) {
      if (err instanceof ValidationError) {
        logger.warn(
          {
            tenantId,
            instanceId,
            actorId: input.actorId,
            reservedFields: err.fields.map((f) => f.field),
          },
          "Security: attempt to update reserved internal field blocked",
        );
      }
      throw err;
    }

    // Integration contract D2 / R3 / V2: copied fields declared on the workflow
    // are read-only in OpenWind (users, internal API, and automation actions) on
    // source-linked items. Unchanged values echoed back by full-form edit UIs
    // are allowed.
    const readOnlyErrors = await checkCopiedFieldsReadOnly(
      db,
      tenantId,
      existing.workflowId,
      existing.sourceSystem ?? null,
      (existing.fields ?? {}) as Record<string, unknown>,
      input.fields,
    );
    if (readOnlyErrors.length > 0) {
      throw new ValidationError(readOnlyErrors);
    }

    // Step 1: validate only the provided fields (type/format checks)
    const partialSchema = await getValidationSchema(
      db,
      existing.entityTypeId,
      tenantId,
      "update",
    );
    const partialResult = partialSchema.safeParse(input.fields, {
      reportInput: true,
    });
    if (!partialResult.success) {
      throw new ValidationError(transformZodErrors(partialResult.error));
    }

    // Step 2: merge and validate the full result (catches required-field clearing).
    // Skip for child tickets — they are intentionally created with minimal fields
    // and do not satisfy the parent entity type's required fields. Determined
    // from the actual entity_relations table, not a heuristic on field content
    // (a `child_status` field on an unrelated entity type must not silently
    // skip validation just because it happens to share that field name).
    const isChildTicket =
      (await getParentId(db, tenantId, instanceId)) !== null;
    const merged = {
      ...(existing.fields as Record<string, unknown>),
      ...(partialResult.data as Record<string, unknown>),
    };
    // validatedFields feeds formula computation and downstream processing.
    // For non-child tickets this is the zod-parsed/coerced fullResult.data —
    // using the raw `merged` here was a regression that silently fed
    // pre-coercion values into applyFormulaFields for every entity type, not
    // just child tickets. Child tickets have no "full" schema to validate
    // against (see above), so merged is the only value available for them.
    let validatedFields: Record<string, unknown> = merged;
    if (!isChildTicket) {
      const fullSchema = await getValidationSchema(
        db,
        existing.entityTypeId,
        tenantId,
        "create",
      );
      const fullResult = fullSchema.safeParse(merged, { reportInput: true });
      if (!fullResult.success) {
        throw new ValidationError(transformZodErrors(fullResult.error));
      }
      // Keys the type doesn't define (__accessUsers, a team_id on a type without that field,
      // child_status) aren't the client's to set -- the update schema already drops them from
      // the input -- but they must survive: the create schema would strip them from `merged`.
      validatedFields = {
        ...(existing.fields as Record<string, unknown>),
        ...(fullResult.data as Record<string, unknown>),
      };
    }

    const entityType = await loadEntityType(
      db,
      existing.entityTypeId,
      tenantId,
    );
    if (!isChildTicket) {
      const crossErrors = runCrossFieldValidators(
        entityType.name,
        validatedFields,
        "update",
      );
      if (crossErrors.length > 0) throw new ValidationError(crossErrors);
    }

    const allFields = await loadEntityFields(
      db,
      existing.entityTypeId,
      tenantId,
    );

    // Cross-tenant reference guards (update path): validate only the fields
    // being changed — existing refs were validated on create / prior update.
    // input.fields is narrowed to Record<string,unknown> by the enclosing if.
    const providedFields = input.fields;
    const updatedEntityRefFields = allFields.filter(
      (f) => f.fieldType === "entity_ref" && f.name in providedFields,
    );
    const updatedUserRefFields = allFields.filter(
      (f) => f.fieldType === "user_ref" && f.name in providedFields,
    );
    if (updatedEntityRefFields.length > 0 || updatedUserRefFields.length > 0) {
      const [refErrors, userRefErrors] = await Promise.all([
        updatedEntityRefFields.length > 0
          ? validateEntityRefs(
              db,
              tenantId,
              providedFields,
              updatedEntityRefFields,
            )
          : Promise.resolve([]),
        updatedUserRefFields.length > 0
          ? validateUserRefs(db, tenantId, providedFields, updatedUserRefFields)
          : Promise.resolve([]),
      ]);
      const allRefErrors = [...refErrors, ...userRefErrors];
      if (allRefErrors.length > 0) throw new ValidationError(allRefErrors);
    }

    const fieldsWithFormulas = await applyFormulaFields(
      allFields,
      validatedFields,
    );

    // Line-items tables named in the input: checked against the revision, validated, stored with
    // row ids, revision raised by one. Everything else about the record is as before.
    const lineItemsWrite = prepareLineItemsOnUpdate(
      allFields,
      existing.fields as Record<string, unknown>,
      providedFields,
      input.expectedRevs,
    );
    const storedFields = bumpWrittenRevisions(
      {
        ...fieldsWithFormulas,
        ...Object.fromEntries(
          lineItemsWrite.written.map((name) => [
            name,
            lineItemsWrite.fields[name],
          ]),
        ),
      },
      lineItemsWrite.written,
    );

    const updates: Partial<typeof entityInstances.$inferInsert> = {
      fields: storedFields,
      updatedAt: new Date(),
    };
    if (input.assignedTo !== undefined) {
      updates.assignedTo = input.assignedTo;
    }
    if (input.dueDate !== undefined) {
      if (input.dueDate) {
        const dueDateErrors = validateDueDateEdit(input.dueDate, existing);
        if (dueDateErrors.length > 0) throw new ValidationError(dueDateErrors);
      }
      updates.dueDate = input.dueDate ? new Date(input.dueDate) : null;
    }
    checkEditKeepsMandatoryValues(
      tenantId,
      existing,
      fieldsWithFormulas["title"],
      updates.dueDate,
      "updateEntity",
    );
    if (input.currentState !== undefined && input.currentState !== null) {
      if (isChildTicket) {
        if (!CHILD_TICKET_STATES.includes(input.currentState)) {
          throw new ValidationError([
            {
              field: "currentState",
              code: "invalid",
              message: `Child ticket state must be one of: ${CHILD_TICKET_STATES.join(", ")}`,
            },
          ]);
        }
        // #1694: a workflow may declare a step under one of these names.
        if (existing.workflowId) {
          await lockStateForEntry(
            db,
            tenantId,
            existing.workflowId,
            input.currentState,
          );
        }
        await assertDirectStateWriteAllowed(
          db,
          tenantId,
          instanceId,
          existing,
          input.currentState,
          true,
        );
      } else if (existing.workflowId) {
        await assertDirectStateWriteAllowed(
          db,
          tenantId,
          instanceId,
          existing,
          input.currentState,
          false,
        );
        const states = await db
          .select({ name: workflowStates.name })
          .from(workflowStates)
          .where(
            and(
              eq(workflowStates.workflowId, existing.workflowId),
              eq(workflowStates.tenantId, tenantId),
            ),
          );
        const validStates = states.map((s) => s.name);
        if (
          !validStates.includes(input.currentState) ||
          !(await lockStateForEntry(
            db,
            tenantId,
            existing.workflowId,
            input.currentState,
          ))
        ) {
          throw new ValidationError([
            {
              field: "currentState",
              code: "invalid",
              message: `Invalid state '${input.currentState}' for the workflow. Valid states are: ${validStates.join(", ")}`,
            },
          ]);
        }
      }
      updates.currentState = input.currentState;
    }

    const [row] = await db
      .update(entityInstances)
      .set(updates)
      .where(
        and(
          eq(entityInstances.id, instanceId),
          eq(entityInstances.tenantId, tenantId),
        ),
      )
      .returning();

    if (!row) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

    if (row.assignedTo !== null && row.assignedTo !== existing.assignedTo) {
      await db.insert(outboxEvents).values({
        tenantId,
        eventType: "entity.assigned",
        version: 1,
        payload: buildEntityAssignedPayload(
          tenantId,
          row.id,
          row.entityTypeId,
          row.assignedTo,
          resolveAssignedBy(input.actorId, row.createdBy),
          input.depth,
        ),
      });
    }

    // Notifies the user who LOST the assignment, distinct from the above
    // entity.assigned (which only ever notifies the new assignee) —
    // requires a real previous assignee, so this never fires on a
    // first-time assignment (existing.assignedTo === null).
    if (
      existing.assignedTo !== null &&
      row.assignedTo !== existing.assignedTo
    ) {
      await db.insert(outboxEvents).values({
        tenantId,
        eventType: "entity.unassigned",
        version: 1,
        payload: buildEntityUnassignedPayload(
          tenantId,
          row.id,
          row.entityTypeId,
          existing.assignedTo,
          input.actorId ?? null,
          input.depth,
        ),
      });
    }

    if (input.dueDate !== undefined) {
      await rescheduleDueDate(
        db,
        tenantId,
        row.id,
        row.entityTypeId,
        existing.dueDate,
        row.dueDate,
      );
    }

    // Logging logic — for child tickets with null workflowId (legacy data before
    // inheritance fix), fall back to the parent's workflowId via the relation.
    let effectiveWorkflowId = row.workflowId;
    if (!effectiveWorkflowId) {
      const [parentRel] = await db
        .select({ toInstanceId: entityRelations.toInstanceId })
        .from(entityRelations)
        .where(
          and(
            eq(entityRelations.fromInstanceId, instanceId),
            eq(entityRelations.tenantId, tenantId),
            eq(entityRelations.relationType, "child_of"),
            isNull(entityRelations.deletedAt),
          ),
        )
        .limit(1);
      if (parentRel) {
        const [parent] = await db
          .select({ workflowId: entityInstances.workflowId })
          .from(entityInstances)
          .where(
            and(
              eq(entityInstances.id, parentRel.toInstanceId),
              eq(entityInstances.tenantId, tenantId),
            ),
          )
          .limit(1);
        effectiveWorkflowId = parent?.workflowId ?? null;
      }
    }
    if (effectiveWorkflowId) {
      // Diff on raw values (redacting first would make every pii/financial
      // change look like a no-op, since both sides would collapse to the
      // same "[REDACTED]" string) — redact only the values actually stored.
      const updateSensitivity = buildSensitivityMap(allFields);
      const oldFields = existing.fields as Record<string, unknown>;
      const newFields = row.fields as Record<string, unknown>;
      const changed: Record<string, { old: unknown; new: unknown }> = {};
      // A line-items table is recorded as its row count, totals and a row-level diff, never its rows;
      // a table tagged pii or financial keeps count and totals and redacts the diff (ADR-026 Decision 8).
      const oldView = lineItemsSummaryView(allFields, oldFields);
      const newView = lineItemsSummaryView(allFields, newFields, oldFields);
      const tableNames = new Set(lineItemFields(allFields).map((f) => f.name));
      for (const key of Object.keys(newFields)) {
        if (key === REVISION_KEY) continue;
        if (JSON.stringify(oldFields[key]) !== JSON.stringify(newFields[key])) {
          const sensitivity = updateSensitivity.get(key);
          const isSensitive =
            sensitivity === "pii" || sensitivity === "financial";
          if (tableNames.has(key)) {
            const after = newView[key] as Record<string, unknown>;
            changed[key] = {
              old: oldView[key],
              new: isSensitive ? { ...after, diff: "[REDACTED]" } : after,
            };
            continue;
          }
          changed[key] = {
            old: isSensitive ? "[REDACTED]" : oldFields[key],
            new: isSensitive ? "[REDACTED]" : newFields[key],
          };
        }
      }
      if (existing.assignedTo !== row.assignedTo) {
        changed["assignedTo"] = {
          old: existing.assignedTo,
          new: row.assignedTo,
        };
      }
      if (existing.currentState !== row.currentState) {
        changed["state"] = {
          old: existing.currentState,
          new: row.currentState,
        };
      }

      if (
        Object.keys(changed).length > 0 ||
        existing.currentState !== row.currentState
      ) {
        await db.insert(workflowEvents).values({
          tenantId,
          instanceId,
          workflowId: effectiveWorkflowId,
          fromState: existing.currentState,
          toState: row.currentState,
          triggeredBy: "user",
          actorId: input.actorId ?? null,
          comment:
            existing.currentState !== row.currentState
              ? `State changed to ${row.currentState}`
              : "Record updated",
          metadata: {
            type: "update",
            changed,
            actorName: input.actorName ?? null,
          },
        });
      }

      // A genuine custom-field edit notifies creator + assignedTo. Deliberately
      // excludes the case where `changed` contains ONLY the synthetic
      // "assignedTo"/"state" pseudo-keys above — those are entity.assigned's and
      // workflow.transitioned's jobs respectively, and firing both here too would
      // double-notify.
      const realFieldKeys = Object.keys(changed).filter(
        (k) => k !== "assignedTo" && k !== "state",
      );
      if (realFieldKeys.length > 0) {
        await db.insert(outboxEvents).values({
          tenantId,
          eventType: "entity.updated",
          version: 1,
          payload: {
            eventType: "entity.updated",
            version: 1,
            tenantId,
            instanceId,
            entityTypeId: existing.entityTypeId,
            actorId: input.actorId ?? null,
            // docs/specs/oncall-routing.md T13/T28 — resolve_oncall and
            // dispatch_severity_notification need to know WHICH fields
            // changed (and their old/new values), not just that something
            // did. `changed` is already computed above for the
            // workflowEvents "Record updated" entry -- reused as-is here.
            changed,
          },
        });
      }
    }

    logger.info({ tenantId, instanceId }, "Entity updated");

    await fireEntityAuditHook({
      db,
      tenantId,
      actorId: input.actorId ?? "system",
      actorType:
        input.actorType ?? (input.actorId !== undefined ? "user" : "system"),
      resourceType: entityType.name,
      resourceId: instanceId,
      action: "updated",
      beforeSnapshot: withDueDateChange(
        lineItemsAuditSnapshots(
          allFields,
          existing.fields as Record<string, unknown>,
          row.fields as Record<string, unknown>,
        ),
        existing.dueDate,
        row.dueDate,
      ).before,
      afterSnapshot: withDueDateChange(
        lineItemsAuditSnapshots(
          allFields,
          existing.fields as Record<string, unknown>,
          row.fields as Record<string, unknown>,
        ),
        existing.dueDate,
        row.dueDate,
      ).after,
      entityFields: allFields.map((f) => ({
        name: f.name,
        sensitivity: f.sensitivity,
      })),
    });

    const updated = rowToInstance(row);
    updated.fields = shapeLineItemsForRead(allFields, updated.fields, "get");
    return updated;
  }

  // Fields not provided — updating assignedTo and/or currentState and/or dueDate
  if (
    input.assignedTo !== undefined ||
    input.currentState !== undefined ||
    input.dueDate !== undefined
  ) {
    const isChildTicket2 =
      (await getParentId(db, tenantId, instanceId)) !== null;
    const updates: Partial<typeof entityInstances.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.assignedTo !== undefined) {
      updates.assignedTo = input.assignedTo;
    }
    if (input.dueDate !== undefined) {
      if (input.dueDate) {
        const dueDateErrors = validateDueDateEdit(input.dueDate, existing);
        if (dueDateErrors.length > 0) throw new ValidationError(dueDateErrors);
      }
      updates.dueDate = input.dueDate ? new Date(input.dueDate) : null;
    }
    checkEditKeepsMandatoryValues(
      tenantId,
      existing,
      (existing.fields as Record<string, unknown>)["title"],
      updates.dueDate,
      "updateEntity",
    );
    if (input.currentState !== undefined && input.currentState !== null) {
      if (isChildTicket2) {
        if (!CHILD_TICKET_STATES.includes(input.currentState)) {
          throw new ValidationError([
            {
              field: "currentState",
              code: "invalid",
              message: `Child ticket state must be one of: ${CHILD_TICKET_STATES.join(", ")}`,
            },
          ]);
        }
        // #1694: a workflow may declare a step under one of these names.
        if (existing.workflowId) {
          await lockStateForEntry(
            db,
            tenantId,
            existing.workflowId,
            input.currentState,
          );
        }
        await assertDirectStateWriteAllowed(
          db,
          tenantId,
          instanceId,
          existing,
          input.currentState,
          true,
        );
      } else if (existing.workflowId) {
        await assertDirectStateWriteAllowed(
          db,
          tenantId,
          instanceId,
          existing,
          input.currentState,
          false,
        );
        const states = await db
          .select({ name: workflowStates.name })
          .from(workflowStates)
          .where(
            and(
              eq(workflowStates.workflowId, existing.workflowId),
              eq(workflowStates.tenantId, tenantId),
            ),
          );
        const validStates = states.map((s) => s.name);
        if (
          !validStates.includes(input.currentState) ||
          !(await lockStateForEntry(
            db,
            tenantId,
            existing.workflowId,
            input.currentState,
          ))
        ) {
          throw new ValidationError([
            {
              field: "currentState",
              code: "invalid",
              message: `Invalid state '${input.currentState}' for the workflow. Valid states are: ${validStates.join(", ")}`,
            },
          ]);
        }
      }
      updates.currentState = input.currentState;
    }

    const [row] = await db
      .update(entityInstances)
      .set(updates)
      .where(
        and(
          eq(entityInstances.id, instanceId),
          eq(entityInstances.tenantId, tenantId),
        ),
      )
      .returning();

    if (!row) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

    if (row.assignedTo !== null && row.assignedTo !== existing.assignedTo) {
      await db.insert(outboxEvents).values({
        tenantId,
        eventType: "entity.assigned",
        version: 1,
        payload: buildEntityAssignedPayload(
          tenantId,
          row.id,
          row.entityTypeId,
          row.assignedTo,
          resolveAssignedBy(input.actorId, row.createdBy),
          input.depth,
        ),
      });
    }

    // Notifies the user who LOST the assignment, distinct from the above
    // entity.assigned (which only ever notifies the new assignee) —
    // requires a real previous assignee, so this never fires on a
    // first-time assignment (existing.assignedTo === null).
    if (
      existing.assignedTo !== null &&
      row.assignedTo !== existing.assignedTo
    ) {
      await db.insert(outboxEvents).values({
        tenantId,
        eventType: "entity.unassigned",
        version: 1,
        payload: buildEntityUnassignedPayload(
          tenantId,
          row.id,
          row.entityTypeId,
          existing.assignedTo,
          input.actorId ?? null,
          input.depth,
        ),
      });
    }

    if (input.dueDate !== undefined) {
      await rescheduleDueDate(
        db,
        tenantId,
        row.id,
        row.entityTypeId,
        existing.dueDate,
        row.dueDate,
      );
    }

    // Logging logic for assignedTo and/or currentState update
    let effectiveWorkflowId2 = row.workflowId;
    if (!effectiveWorkflowId2) {
      const [parentRel2] = await db
        .select({ toInstanceId: entityRelations.toInstanceId })
        .from(entityRelations)
        .where(
          and(
            eq(entityRelations.fromInstanceId, instanceId),
            eq(entityRelations.tenantId, tenantId),
            eq(entityRelations.relationType, "child_of"),
            isNull(entityRelations.deletedAt),
          ),
        )
        .limit(1);
      if (parentRel2) {
        const [parent2] = await db
          .select({ workflowId: entityInstances.workflowId })
          .from(entityInstances)
          .where(
            and(
              eq(entityInstances.id, parentRel2.toInstanceId),
              eq(entityInstances.tenantId, tenantId),
            ),
          )
          .limit(1);
        effectiveWorkflowId2 = parent2?.workflowId ?? null;
      }
    }
    if (effectiveWorkflowId2) {
      const changed: Record<string, { old: unknown; new: unknown }> = {};
      if (existing.assignedTo !== row.assignedTo) {
        changed["assignedTo"] = {
          old: existing.assignedTo,
          new: row.assignedTo,
        };
      }
      if (existing.currentState !== row.currentState) {
        changed["state"] = {
          old: existing.currentState,
          new: row.currentState,
        };
      }

      if (
        existing.currentState !== row.currentState ||
        Object.keys(changed).length > 0
      ) {
        await db.insert(workflowEvents).values({
          tenantId,
          instanceId,
          workflowId: effectiveWorkflowId2,
          fromState: existing.currentState,
          toState: row.currentState,
          triggeredBy: "user",
          actorId: input.actorId ?? null,
          comment:
            existing.currentState !== row.currentState
              ? `State changed to ${row.currentState}`
              : "Record updated",
          metadata: {
            type: "update",
            changed,
            actorName: input.actorName ?? null,
          },
        });
      }
    }

    // This branch writes no audit entry for an assignee or state change, and keeps it that way.
    // A due date edit is audited (docs/specs/due-date.md R9): who, the old and the new date.
    if (existing.dueDate?.getTime() !== row.dueDate?.getTime()) {
      const [dueEntityType, dueAllFields] = await Promise.all([
        loadEntityType(db, existing.entityTypeId, tenantId),
        loadEntityFields(db, existing.entityTypeId, tenantId),
      ]);
      const dueSnapshots = withDueDateChange(
        { before: {}, after: {} },
        existing.dueDate,
        row.dueDate,
      );
      await fireEntityAuditHook({
        db,
        tenantId,
        actorId: input.actorId ?? "system",
        actorType:
          input.actorType ?? (input.actorId !== undefined ? "user" : "system"),
        resourceType: dueEntityType.name,
        resourceId: instanceId,
        action: "updated",
        beforeSnapshot: dueSnapshots.before,
        afterSnapshot: dueSnapshots.after,
        entityFields: dueAllFields.map((f) => ({
          name: f.name,
          sensitivity: f.sensitivity,
        })),
      });
    }

    return rowToShapedInstance(db, tenantId, row, true);
  }

  return rowToShapedInstance(db, tenantId, existing, true);
}

// docs/specs/ticket-severity-and-tags.md, Phase 2 (T7). Deliberately NOT folded
// into updateEntity — that function's fields/state branching is already large,
// and severity has no interaction with field validation, formulas, or workflow
// state, so a small dedicated update keeps both functions easier to reason
// about. Callers (the route layer) own defaulting-to-Medium and the
// required-on-save gate; this function only ever writes the value it's given.
export async function setEntityInstanceSeverity(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
  severity: TicketSeverity,
): Promise<{
  instance: EntityInstance;
  previousSeverity: TicketSeverity | null;
}> {
  const [existing] = await db
    .select()
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
      ),
    )
    .limit(1);
  if (!existing) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

  const [updated] = await db
    .update(entityInstances)
    .set({ severity, updatedAt: new Date() })
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
      ),
    )
    .returning();
  if (!updated) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

  return {
    // Shaped like every other return path: the record may hold a line-items table (#1259).
    instance: await rowToShapedInstance(db, tenantId, updated, true),
    previousSeverity: (existing.severity as TicketSeverity | null) ?? null,
  };
}

// docs/specs/ticket-severity-and-tags.md, Phase 2 (T8). Uniqueness on
// (tenantId, entityInstanceId, tagText) is enforced by the DB (migration
// 0092) — this function relies on that constraint rather than a
// read-then-write pre-check, so two concurrent submits of the same
// normalized tag can't both succeed (see the migration's own comment).
export async function addEntityInstanceTag(
  db: DbOrTx,
  tenantId: string,
  entityInstanceId: string,
  rawTagText: string,
  createdBy: string,
): Promise<EntityInstanceTag> {
  const tagText = normalizeTagText(rawTagText);
  if (tagText.length === 0 || tagText.length > TAG_TEXT_MAX_LENGTH) {
    throw new ValidationError([
      {
        field: "tagText",
        code: "invalid",
        message: `Tag must be 1-${TAG_TEXT_MAX_LENGTH} characters after trimming`,
      },
    ]);
  }

  const [instance] = await db
    .select({ id: entityInstances.id })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.id, entityInstanceId),
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
      ),
    )
    .limit(1);
  if (!instance)
    throw new EntityError("ENTITY_NOT_FOUND", { entityInstanceId });

  try {
    const [row] = await db
      .insert(entityInstanceTags)
      .values({ tenantId, entityInstanceId, tagText, createdBy })
      .returning();
    if (!row) throw new EntityError("TAG_NOT_FOUND", { entityInstanceId });
    return {
      id: row.id,
      tenantId: row.tenantId,
      entityInstanceId: row.entityInstanceId,
      tagText: row.tagText,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    };
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new EntityError("TAG_ALREADY_EXISTS", {
        entityInstanceId,
        tagText,
      });
    }
    throw err;
  }
}

// docs/specs/ticket-severity-and-tags.md, Phase 2 (T9). Creator-lock: only
// the tag's own creator may remove it, unless `allowAdminOverride` is true
// (the route layer sets this only for global/workflow admins — see §V).
export async function removeEntityInstanceTag(
  db: DbOrTx,
  tenantId: string,
  entityInstanceId: string,
  tagId: string,
  requestingUserId: string,
  allowAdminOverride: boolean,
): Promise<EntityInstanceTag> {
  const [existing] = await db
    .select()
    .from(entityInstanceTags)
    .where(
      and(
        eq(entityInstanceTags.id, tagId),
        eq(entityInstanceTags.entityInstanceId, entityInstanceId),
        eq(entityInstanceTags.tenantId, tenantId),
      ),
    )
    .limit(1);
  if (!existing) throw new EntityError("TAG_NOT_FOUND", { tagId });

  if (existing.createdBy !== requestingUserId && !allowAdminOverride) {
    throw new EntityError("TAG_FORBIDDEN", { tagId });
  }

  await db
    .delete(entityInstanceTags)
    .where(
      and(
        eq(entityInstanceTags.id, tagId),
        eq(entityInstanceTags.tenantId, tenantId),
      ),
    );

  return {
    id: existing.id,
    tenantId: existing.tenantId,
    entityInstanceId: existing.entityInstanceId,
    tagText: existing.tagText,
    createdBy: existing.createdBy,
    createdAt: existing.createdAt,
  };
}

export async function listEntityInstanceTags(
  db: DbOrTx,
  tenantId: string,
  entityInstanceId: string,
): Promise<EntityInstanceTag[]> {
  const rows = await db
    .select()
    .from(entityInstanceTags)
    .where(
      and(
        eq(entityInstanceTags.entityInstanceId, entityInstanceId),
        eq(entityInstanceTags.tenantId, tenantId),
      ),
    )
    .orderBy(asc(entityInstanceTags.createdAt));
  return rows.map((row) => ({
    id: row.id,
    tenantId: row.tenantId,
    entityInstanceId: row.entityInstanceId,
    tagText: row.tagText,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  }));
}

export async function deleteEntity(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
  actorId?: string,
): Promise<void> {
  // Single UPDATE...RETURNING: soft-deletes the row and captures the pre-deletion
  // fields snapshot for the audit log in one round trip. The isNull guard ensures
  // idempotency — a second delete attempt returns no rows → ENTITY_NOT_FOUND.
  const [row] = await db
    .update(entityInstances)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
      ),
    )
    .returning();

  if (!row) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

  // Cascade-cancel (docs/specs/due-date.md R6): a pending overdue trigger for
  // an archived/deleted instance must never fire.
  if (row.dueDate !== null) {
    await rescheduleDueDate(
      db,
      tenantId,
      row.id,
      row.entityTypeId,
      row.dueDate,
      null,
    );
  }

  logger.info({ tenantId, instanceId }, "Entity soft-deleted");

  const [entityType, allFields] = await Promise.all([
    loadEntityType(db, row.entityTypeId, tenantId),
    loadEntityFields(db, row.entityTypeId, tenantId),
  ]);

  await fireEntityAuditHook({
    db,
    tenantId,
    actorId: actorId ?? "system",
    actorType: actorId !== undefined ? "user" : "system",
    resourceType: entityType.name,
    resourceId: instanceId,
    action: "deleted",
    beforeSnapshot: lineItemsAuditSnapshots(
      allFields,
      row.fields as Record<string, unknown>,
      null,
    ).before,
    afterSnapshot: null,
    entityFields: allFields.map((f) => ({
      name: f.name,
      sensitivity: f.sensitivity,
    })),
  });
}

export async function listEntities(
  db: DbOrTx,
  tenantId: string,
  input: ListEntitiesInput,
): Promise<CursorPage<EntityInstance>> {
  const limit = Math.min(input.limit ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);

  const conditions = [
    eq(entityInstances.tenantId, tenantId),
    eq(entityInstances.entityTypeId, input.entityTypeId),
  ];

  // Visibility predicates (`deletedAt`, `scopeToUserId`, `serviceScope` below): any new
  // visibility/access predicate added here MUST also be mirrored in the `cursorCreatedAt`
  // subquery below so a crafted cursor cannot act as a same-tenant existence or timestamp oracle.
  if (!input.includeDeleted) {
    conditions.push(isNull(entityInstances.deletedAt));
  }
  if (input.state !== undefined) {
    conditions.push(eq(entityInstances.currentState, input.state));
  }
  if (input.assignedTo !== undefined) {
    conditions.push(eq(entityInstances.assignedTo, input.assignedTo));
  }
  if (input.unassigned) {
    conditions.push(isNull(entityInstances.assignedTo));
  }
  // docs/specs/ticket-severity-and-tags.md R6 — OR across the given levels.
  if (input.severity !== undefined && input.severity.length > 0) {
    conditions.push(inArray(entityInstances.severity, input.severity));
  }
  // T16 — records-page Source filter, converted from client-side to
  // server-side. See docs/specs/third-party-api-origin-tagging.md for the
  // origin_mechanism column semantics.
  if (input.origin === "internal") {
    conditions.push(isNull(entityInstances.originMechanism));
  } else if (input.origin === "external") {
    conditions.push(eq(entityInstances.originMechanism, "api"));
  } else if (input.origin === "redirected") {
    conditions.push(eq(entityInstances.originMechanism, "handoff"));
  }
  // docs/specs/ticket-severity-and-tags.md R6 — substring match (live
  // type-ahead UX) on an already-normalized tag (the route layer normalizes
  // before this call); wildcard chars in the user's input are escaped so a
  // literal "%"/"_" in a tag search can't act as a SQL wildcard.
  if (input.tag !== undefined) {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM entity_instance_tags eit
        WHERE eit.entity_instance_id = ${entityInstances.id}
          AND eit.tenant_id = ${tenantId}
          AND eit.tag_text ILIKE ${`%${escapeLikePattern(input.tag)}%`} ESCAPE '\\'
      )`,
    );
  }
  if (input.scopeToUserId !== undefined) {
    // Reuses the exact OR shape apps/api/src/routes/entities/my-tickets.ts
    // already relies on (createdBy/assignedTo/__accessUsers), per
    // docs/specs/workflow-open-ticket-creation.md §I.3 instruction #4 — not a
    // new, separately-indexed path to the same data.
    //
    // entity_instances_fields_gin_idx uses jsonb_path_ops, which supports `@>`
    // containment but not the `?` key-exists operator used in the third
    // branch, so that branch is never index-assisted. EXPLAIN ANALYZE against
    // 20k synthetic rows for one entity_type/tenant (2026-08-05, PR #337
    // review): the planner uses entity_instances_tenant_type_idx
    // (tenant_id, entity_type_id) to narrow the set first, then evaluates
    // this OR as a linear filter over the narrowed rows — 2.8ms, no
    // sequential scan of the full table. Same plan shape my-tickets.ts
    // already produces, so this isn't a regression, just the same
    // already-accepted tradeoff reused at a new call site. Revisit
    // (e.g. an expression index on `fields->'__accessUsers'`, or migrating
    // this branch to `@>` a normalized array column) if per-type row counts
    // grow well past pilot scale.
    // or() with 3 fixed args is always defined — the `| undefined` in its
    // return type only covers the zero-args case, which never happens here.
    const scopeCondition = or(
      eq(entityInstances.createdBy, input.scopeToUserId),
      eq(entityInstances.assignedTo, input.scopeToUserId),
      sql`${entityInstances.fields}->'__accessUsers' ? ${input.scopeToUserId}`,
    );
    if (scopeCondition) conditions.push(scopeCondition);
  }
  if (input.serviceScope !== undefined) {
    const ownUnlinked = and(
      isNull(entityInstances.sourceSystem),
      eq(entityInstances.createdBy, input.serviceScope.actorId),
    );
    const serviceCondition = input.serviceScope.sourceSlug
      ? or(
          eq(entityInstances.sourceSystem, input.serviceScope.sourceSlug),
          ownUnlinked,
        )
      : ownUnlinked;
    if (serviceCondition) conditions.push(serviceCondition);
  }
  const hasFieldFilters =
    input.fieldFilters !== undefined &&
    Object.keys(input.fieldFilters).length > 0;
  if (hasFieldFilters && input.fieldFilters !== undefined) {
    // A containment filter would let a caller probe the cells of a line-items table, or an engine
    // key, one guess at a time, although a list shows only counts and totals (#1259).
    const filterKeys = Object.keys(input.fieldFilters);
    const tableNames = new Set(
      lineItemFields(
        await loadEntityFields(db, input.entityTypeId, tenantId),
      ).map((f) => f.name),
    );
    const refused = filterKeys.filter(
      (k) => k.startsWith("__") || tableNames.has(k),
    );
    if (refused.length > 0) {
      throw new ValidationError(
        refused.map((k) => ({
          field: k,
          code: "NOT_FILTERABLE",
          message: "This field cannot be used to filter a list.",
        })),
      );
    }
    conditions.push(
      sql`${entityInstances.fields} @> ${JSON.stringify(input.fieldFilters)}::jsonb`,
    );
  }
  if (input.rootOnly) {
    conditions.push(
      notExists(
        db
          .select({ id: entityRelations.id })
          .from(entityRelations)
          .where(
            and(
              eq(entityRelations.tenantId, tenantId),
              eq(entityRelations.fromInstanceId, entityInstances.id),
              eq(entityRelations.relationType, "child_of"),
              isNull(entityRelations.deletedAt),
            ),
          ),
      ),
    );
  }
  const order = input.order ?? "asc";
  if (input.cursor) {
    const decoded = decodeCursor(input.cursor);
    // A cursor issued for the other order is treated like an invalid one: it would skip or repeat rows.
    if (decoded?.order === order) {
      // The cursor holds only milliseconds and Postgres keeps microseconds, so the exact time is read back
      // from the cursor's own row. Scope the lookup to the same visibility predicates as the outer query
      // (`deletedAt`, `scopeToUserId`, `serviceScope` above) — any new visibility predicate added to
      // `listEntities` MUST also be mirrored here so a crafted cursor cannot probe existence or
      // timestamps of inaccessible rows in the tenant.
      // The fallback stays inside the subquery: outside it, RLS stops Postgres from using the index.
      // In desc order, add 1 ms to the floored fallback so a deleted pivot row never skips same-ms rows.
      const deletedFilter = input.includeDeleted
        ? sql``
        : sql` AND c.deleted_at IS NULL`;
      const userScopeFilter =
        input.scopeToUserId !== undefined
          ? sql` AND (c.created_by = ${input.scopeToUserId} OR c.assigned_to = ${input.scopeToUserId} OR c.fields->'__accessUsers' ? ${input.scopeToUserId})`
          : sql``;
      const serviceScopeFilter =
        input.serviceScope === undefined
          ? sql``
          : input.serviceScope.sourceSlug
            ? sql` AND (c.source_system = ${input.serviceScope.sourceSlug} OR (c.source_system IS NULL AND c.created_by = ${input.serviceScope.actorId}))`
            : sql` AND (c.source_system IS NULL AND c.created_by = ${input.serviceScope.actorId})`;
      const fallbackTime =
        order === "desc"
          ? sql`${decoded.createdAt.toISOString()}::timestamptz + interval '1 millisecond'`
          : sql`${decoded.createdAt.toISOString()}::timestamptz`;
      const cursorCreatedAt = sql`(
        SELECT coalesce(max(c.created_at), ${fallbackTime})
        FROM entity_instances c
        WHERE c.tenant_id = ${tenantId}
          AND c.id = ${decoded.id}::uuid
          AND c.entity_type_id = ${input.entityTypeId}${deletedFilter}${userScopeFilter}${serviceScopeFilter}
      )`;
      const beyond = order === "desc" ? sql`<` : sql`>`;
      conditions.push(
        sql`(${entityInstances.createdAt}, ${entityInstances.id}) ${beyond} (${cursorCreatedAt}, ${decoded.id}::uuid)`,
      );
    }
  }

  // Postgres cannot estimate the jsonb filters, and in index order it may read every ticket to find a few
  // matches. Adding nothing to the column keeps the order and makes it filter first, then sort.
  // Benchmark (Postgres 16, 200k rows): in index order a selective custom-field filter regressed from
  // ~50 ms to ~230 ms, whereas `+ interval '0'` kept custom-field filters at 51 ms and `scopeToUserId`
  // ("My tickets") at 59 ms (vs 58 ms before) — re-check this hint on future Postgres major upgrades.
  const filtersJsonb = input.scopeToUserId !== undefined || hasFieldFilters;
  const sortTime = filtersJsonb
    ? sql`${entityInstances.createdAt} + interval '0'`
    : entityInstances.createdAt;

  const rows = await db
    .select()
    .from(entityInstances)
    .where(and(...conditions))
    .orderBy(
      ...(order === "desc"
        ? [desc(sortTime), desc(entityInstances.id)]
        : [asc(sortTime), asc(entityInstances.id)]),
    )
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor(last.createdAt, last.id, order) : null;

  // Batch-resolve lookup fields (two queries per relationType, no N+1),
  // then apply formula fields with lookup values already present.
  const allFields = await loadEntityFields(db, input.entityTypeId, tenantId);
  const instances = data.map((r) => ({
    id: r.id,
    fields: r.fields as Record<string, unknown>,
  }));
  const resolvedMap = await resolveLookupFieldsBatch(
    db,
    tenantId,
    instances,
    allFields,
  );

  const resolvedData = await Promise.all(
    data.map(async (row) => {
      const withLookups =
        resolvedMap.get(row.id) ?? (row.fields as Record<string, unknown>);
      const withFormulas = await applyFormulaFields(allFields, withLookups);
      const instance = rowToInstance(row);
      instance.fields = shapeLineItemsForRead(allFields, withFormulas, "list");
      return instance;
    }),
  );

  return { data: resolvedData, nextCursor };
}

export async function addEntityField(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
  field: Omit<EntityField, "id" | "tenantId">,
): Promise<EntityField> {
  if (isReservedFieldName(field.name)) {
    throw new ValidationError([
      {
        field: "name",
        code: "RESERVED_FIELD",
        message: `Field name '${field.name}' is reserved for internal engine use`,
      },
    ]);
  }

  if (field.fieldType === "line_items") {
    if (!(await isLineItemsEnabledForTenant(db, tenantId))) {
      throw new ValidationError([
        {
          field: "fieldType",
          code: "NOT_AVAILABLE",
          message: "The line-items field type is not available yet.",
        },
      ]);
    }
    // A bad definition is refused here, naming the column, never at read time (ADR-026 Decision 4).
    parseLineItemsConfig(field.config);
  }

  const entityType = await loadEntityType(db, entityTypeId, tenantId);

  if (!entityType.allowCustomFields && entityType.tenantId !== null) {
    throw new EntityError("CUSTOM_FIELDS_NOT_ALLOWED", { entityTypeId });
  }

  await assertFieldCapacity(db, tenantId, entityTypeId);

  const [row] = await db
    .insert(entityFields)
    .values({
      entityTypeId,
      tenantId,
      name: field.name,
      label: field.label,
      fieldType: field.fieldType,
      config: field.config,
      isRequired: field.isRequired,
      isIndexed: field.isIndexed,
      isSystem: field.isSystem,
      sortOrder: field.sortOrder,
      sensitivity: field.sensitivity,
    })
    .returning();

  if (!row) throw new EntityError("ENTITY_TYPE_NOT_FOUND");

  await invalidateSchemaCache(entityTypeId, tenantId);

  return {
    ...row,
    config: row.config as Record<string, unknown>,
    fieldType: row.fieldType as EntityField["fieldType"],
    sensitivity: row.sensitivity as EntityField["sensitivity"],
  };
}

// ── Internal helpers ─────────────────────────────────────────────────────────

/** @internal exported for archive.ts — not part of the package's public API */
export async function loadEntityType(
  db: DbOrTx,
  entityTypeId: string,
  tenantId: string,
): Promise<EntityType> {
  const [row] = await db
    .select()
    .from(entityTypes)
    .where(
      and(
        eq(entityTypes.id, entityTypeId),
        or(isNull(entityTypes.tenantId), eq(entityTypes.tenantId, tenantId)),
      ),
    )
    .limit(1);

  if (!row) throw new EntityError("ENTITY_TYPE_NOT_FOUND", { entityTypeId });

  return {
    ...row,
    tenantId: row.tenantId ?? null,
    moduleId: row.moduleId ?? null,
    icon: row.icon ?? null,
    allowCustomFields: row.allowCustomFields,
  };
}

/** @internal exported for child-relations.ts — not part of the package's public API */
export async function loadEntityFields(
  db: DbOrTx,
  entityTypeId: string,
  tenantId: string,
): Promise<EntityField[]> {
  const rows = await db
    .select()
    .from(entityFields)
    .where(
      and(
        eq(entityFields.entityTypeId, entityTypeId),
        or(isNull(entityFields.tenantId), eq(entityFields.tenantId, tenantId)),
      ),
    )
    .orderBy(entityFields.sortOrder);

  return rows.map((r) => ({
    ...r,
    config: r.config as Record<string, unknown>,
    fieldType: r.fieldType as EntityField["fieldType"],
    sensitivity: r.sensitivity as EntityField["sensitivity"],
  }));
}

/**
 * For a route or a worker that selects records itself and returns their fields (#1259): the shape the
 * engine's own list gives. A line-items table becomes its row count and totals, never its rows, and the
 * revision key is removed. One field-list query per distinct entity type, however many records there are.
 * Anything that returns a record's `fields` without going through getEntity or listEntities has to use it.
 */
export async function shapeFieldsForList(
  db: DbOrTx,
  tenantId: string,
  records: ReadonlyArray<{
    entityTypeId: string;
    fields: Record<string, unknown>;
  }>,
): Promise<Array<Record<string, unknown>>> {
  const byType = new Map<string, EntityField[]>();
  for (const { entityTypeId } of records) {
    if (!byType.has(entityTypeId)) {
      byType.set(
        entityTypeId,
        await loadEntityFields(db, entityTypeId, tenantId),
      );
    }
  }
  return records.map((r) =>
    shapeLineItemsForRead(byType.get(r.entityTypeId) ?? [], r.fields, "list"),
  );
}

export async function checkCopiedFieldsReadOnly(
  db: DbOrTx,
  tenantId: string,
  workflowId: string | null,
  sourceSystem: string | null,
  existingFields: Record<string, unknown>,
  fields: Record<string, unknown>,
): Promise<FieldError[]> {
  const fieldKeys = Object.keys(fields);
  if (!sourceSystem || !workflowId || fieldKeys.length === 0) return [];
  const [wf] = await db
    .select({ copiedFields: workflows.copiedFields })
    .from(workflows)
    .where(
      and(
        eq(workflows.id, workflowId),
        or(eq(workflows.tenantId, tenantId), isNull(workflows.tenantId)),
      ),
    )
    .limit(1);
  const copiedSet = new Set(wf?.copiedFields ?? []);
  if (copiedSet.size === 0) return [];
  return fieldKeys
    .filter(
      (k) =>
        copiedSet.has(k) && !isDeepStrictEqual(existingFields[k], fields[k]),
    )
    .map((field) => ({
      field,
      code: "COPIED_FIELD_READ_ONLY",
      message: `Field '${field}' is owned by the source system and is read-only in OpenWind`,
    }));
}

async function resolveInitialState(
  db: DbOrTx,
  tenantId: string,
  workflowId: string | undefined | null,
): Promise<string> {
  if (!workflowId) return "initial";
  const [wf] = await db
    .select({ initialState: workflows.initialState })
    .from(workflows)
    .where(
      and(
        eq(workflows.id, workflowId),
        or(eq(workflows.tenantId, tenantId), isNull(workflows.tenantId)),
      ),
    )
    .limit(1);
  return wf?.initialState ?? "initial";
}

function runCrossFieldValidators(
  entityTypeName: string,
  fields: Record<string, unknown>,
  mode: "create" | "update",
): FieldError[] {
  const validators = crossFieldValidators.get(entityTypeName) ?? [];
  return validators.flatMap((v) => v(fields, mode));
}

function rowToInstance(
  row: typeof entityInstances.$inferSelect,
): EntityInstance {
  return {
    id: row.id,
    entityTypeId: row.entityTypeId,
    tenantId: row.tenantId,
    workflowId: row.workflowId ?? null,
    currentState: row.currentState,
    fields: row.fields as Record<string, unknown>,
    createdBy: row.createdBy ?? null,
    assignedTo: row.assignedTo ?? null,
    dueDate: row.dueDate ?? null,
    remark: row.remark ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
    // Drizzle infers this text() column as string | null, not the narrower
    // union — migration 0091's CHECK constraint guarantees only these two
    // values (or null) are ever stored, so the type system can't infer it
    // but the DB does enforce it.
    originMechanism: row.originMechanism as "api" | "handoff" | null,
    originOidcClientId: row.originOidcClientId ?? null,
    originPerformerUserId: row.originPerformerUserId ?? null,
    severity: row.severity ?? null,
    sourceSystem: row.sourceSystem ?? null,
    externalRef: row.externalRef ?? null,
    sourceUrl: row.sourceUrl ?? null,
    sourceVersion: row.sourceVersion ?? null,
    sourceRevision: row.sourceRevision ?? null,
    sourceUpdatedAt: row.sourceUpdatedAt ?? null,
    closedAt: row.closedAt ?? null,
  };
}

/**
 * The instance as a read returns it: the reserved revision key is never part of a read, and a
 * line-items table is shaped (ADR-026). A record that has never had a table written has no revision
 * key, so nothing needs shaping and no extra query is made.
 */
async function rowToShapedInstance(
  db: DbOrTx,
  tenantId: string,
  row: typeof entityInstances.$inferSelect,
  always = false,
): Promise<EntityInstance> {
  const instance = rowToInstance(row);
  if (!always && !(REVISION_KEY in instance.fields)) return instance;
  const allFields = await loadEntityFields(db, row.entityTypeId, tenantId);
  instance.fields = shapeLineItemsForRead(allFields, instance.fields, "get");
  return instance;
}

/**
 * A due date lives on the instance row, not in `fields`, so the audit snapshots never held it
 * (docs/specs/due-date.md R9). Adds it, old and new, only when the edit changed it, so the entry of
 * an edit that leaves it alone looks as before.
 */
function withDueDateChange(
  snapshots: {
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  },
  oldDue: Date | null,
  newDue: Date | null,
): {
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
} {
  if ((oldDue?.getTime() ?? null) === (newDue?.getTime() ?? null)) {
    return snapshots;
  }
  return {
    before: {
      ...(snapshots.before ?? {}),
      dueDate: oldDue?.toISOString() ?? null,
    },
    after: {
      ...(snapshots.after ?? {}),
      dueDate: newDue?.toISOString() ?? null,
    },
  };
}

/** Audit snapshots for a record that may hold tables, without a field query when it cannot. */
async function auditSnapshotsFor(
  db: DbOrTx,
  tenantId: string,
  entityTypeId: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): Promise<{
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}> {
  if (!(REVISION_KEY in (before ?? {})) && !(REVISION_KEY in (after ?? {}))) {
    return { before, after };
  }
  const allFields = await loadEntityFields(db, entityTypeId, tenantId);
  return lineItemsAuditSnapshots(allFields, before, after);
}

// ── Bulk operations ───────────────────────────────────────────────────────────

export async function bulkCreateEntities(
  db: DbOrTx,
  tenantId: string,
  inputs: CreateEntityInput[],
): Promise<BulkCreateResult> {
  const errors: BulkCreateResult["errors"] = [];
  const toInsert: Array<typeof entityInstances.$inferInsert> = [];
  // Parallel array to toInsert — captures audit context for each valid item
  const auditMeta: Array<{
    entityTypeName: string;
    createdBy: string | null;
    actorId: string | undefined;
    entityFields: Array<{ name: string; sensitivity: AuditFieldSensitivity }>;
    depth: number | undefined;
  }> = [];

  // Per-type cache: avoids O(N) DB calls for entityType + allFields when many
  // rows share the same type. Schema validation happens first (it already has
  // its own Redis cache), so this cache is only populated for types that have
  // at least one valid item — avoiding wasteful loads on items that fail validation.
  type TypeMeta = {
    entityType: Awaited<ReturnType<typeof loadEntityType>>;
    allFields: Awaited<ReturnType<typeof loadEntityFields>>;
  };
  const typeMetaCache = new Map<string, TypeMeta>();
  // Mandatory-fields lookups, once per batch rather than once per item.
  const checkedTeams = new Set<string>();
  const checkedWorkflows = new Set<string>();
  const typeHasWorkflowCache = new Map<string, boolean>();

  async function getTypeMeta(entityTypeId: string): Promise<TypeMeta> {
    const cached = typeMetaCache.get(entityTypeId);
    if (cached) return cached;
    const [entityType, allFields] = await Promise.all([
      loadEntityType(db, entityTypeId, tenantId),
      loadEntityFields(db, entityTypeId, tenantId),
    ]);
    const meta: TypeMeta = { entityType, allFields };
    typeMetaCache.set(entityTypeId, meta);
    return meta;
  }

  for (const [i, input] of inputs.entries()) {
    try {
      validateReservedFieldNames(input.fields);
    } catch (err) {
      if (err instanceof ValidationError) {
        logger.warn(
          {
            tenantId,
            entityTypeId: input.entityTypeId,
            actorId: input.actorId ?? input.createdBy,
            index: i,
            reservedFields: err.fields.map((f) => f.field),
          },
          "Security: attempt to bulk create reserved internal field blocked",
        );
        errors.push({ index: i, fields: err.fields });
        continue;
      }
      throw err;
    }

    const schema = await getValidationSchema(
      db,
      input.entityTypeId,
      tenantId,
      "create",
    );
    const result = schema.safeParse(input.fields, { reportInput: true });

    if (!result.success) {
      errors.push({ index: i, fields: transformZodErrors(result.error) });
      continue;
    }

    const { entityType, allFields } = await getTypeMeta(input.entityTypeId);
    const tableErrors = bulkLineItemErrors(allFields, input.fields, "create");
    if (tableErrors.length > 0) {
      errors.push({ index: i, fields: tableErrors });
      continue;
    }
    const crossErrors = runCrossFieldValidators(
      entityType.name,
      result.data as Record<string, unknown>,
      "create",
    );
    if (crossErrors.length > 0) {
      errors.push({ index: i, fields: crossErrors });
      continue;
    }
    const fieldsWithFormulas = await applyFormulaFields(
      allFields,
      result.data as Record<string, unknown>,
    );

    const [refErrors, userRefErrors] = await Promise.all([
      validateEntityRefs(
        db,
        tenantId,
        result.data as Record<string, unknown>,
        allFields,
      ),
      validateUserRefs(
        db,
        tenantId,
        result.data as Record<string, unknown>,
        allFields,
      ),
    ]);
    const allRefErrors = [...refErrors, ...userRefErrors];
    if (allRefErrors.length > 0) {
      errors.push({ index: i, fields: allRefErrors });
      continue;
    }

    if (input.dueDate) {
      const dueDateErrors = validateDueDateOnCreate(input.dueDate);
      if (dueDateErrors.length > 0) {
        errors.push({ index: i, fields: dueDateErrors });
        continue;
      }
    }

    // Same team, workflow and mandatory-fields rules as createEntity; a failure rejects
    // only this item. Lookups are cached for the batch.
    try {
      if (input.teamId) {
        if (!checkedTeams.has(input.teamId)) {
          await assertTeamInTenant(db, tenantId, input.teamId);
          checkedTeams.add(input.teamId);
        }
        fieldsWithFormulas["team_id"] = input.teamId;
      }
      if (input.workflowId) {
        const key = `${input.workflowId}:${input.entityTypeId}`;
        if (!checkedWorkflows.has(key)) {
          await assertWorkflowMatchesType(
            db,
            tenantId,
            input.workflowId,
            input.entityTypeId,
          );
          checkedWorkflows.add(key);
        }
      }
      let typeHasWorkflow = typeHasWorkflowCache.get(input.entityTypeId);
      if (!input.workflowId && typeHasWorkflow === undefined) {
        typeHasWorkflow = await entityTypeHasWorkflow(
          db,
          tenantId,
          input.entityTypeId,
        );
        typeHasWorkflowCache.set(input.entityTypeId, typeHasWorkflow);
      }
      if (input.workflowId || typeHasWorkflow) {
        checkMandatoryFields(
          {
            title: fieldsWithFormulas["title"],
            dueDate: input.dueDate,
            remark: input.remark,
            severity: input.severity ?? DEFAULT_TICKET_SEVERITY,
          },
          {
            tenantId,
            entityTypeId: input.entityTypeId,
            path: "bulkCreateEntities",
          },
        );
      }
    } catch (err) {
      if (err instanceof ValidationError) {
        errors.push({ index: i, fields: err.fields });
        continue;
      }
      throw err;
    }

    const initialState = await resolveInitialState(
      db,
      tenantId,
      input.workflowId,
    );
    if (
      input.workflowId &&
      initialState !== "initial" &&
      !(await lockStateForEntry(db, tenantId, input.workflowId, initialState))
    ) {
      throw new ValidationError([
        {
          field: "currentState",
          code: "invalid",
          message: `State '${initialState}' was just removed from the workflow`,
        },
      ]);
    }

    toInsert.push({
      entityTypeId: input.entityTypeId,
      tenantId,
      workflowId: input.workflowId ?? null,
      currentState: initialState,
      fields: fieldsWithFormulas,
      createdBy: input.createdBy ?? null,
      assignedTo: input.assignedTo ?? null,
      dueDate: input.dueDate ? new Date(input.dueDate) : null,
      remark: input.remark ?? null,
      // docs/specs/ticket-severity-and-tags.md R1 — a creation path, same
      // rule as createEntity: never NULL past this point. bulkCreateEntities
      // has no route-level "handoff vs API" distinction createEntity does,
      // so it defaults directly here rather than pushing that decision onto
      // every caller.
      severity: input.severity ?? DEFAULT_TICKET_SEVERITY,
    });

    // Save audit context for this item (parallel to toInsert)
    auditMeta.push({
      entityTypeName: entityType.name,
      createdBy: input.createdBy ?? null,
      actorId: input.actorId,
      entityFields: allFields.map((f) => ({
        name: f.name,
        sensitivity: f.sensitivity,
      })),
      depth: input.depth,
    });
  }

  if (toInsert.length === 0) {
    return { created: [], errors };
  }

  const rows = await db.insert(entityInstances).values(toInsert).returning();

  const created = rows.map(rowToInstance);

  // Outbox events for automation triggers (#126) — see createEntity for the
  // PII/financial redaction rationale. depth is threaded through (#218) via
  // auditMeta, the same parallel-array pattern already used for createdBy/
  // actorId. Sensitivity maps are cached per entity type (via typeMetaCache,
  // already populated above) rather than rebuilt per row.
  const sensitivityByType = new Map<string, Map<string, FieldSensitivity>>();
  function getSensitivityMap(
    entityTypeId: string,
  ): Map<string, FieldSensitivity> {
    const cached = sensitivityByType.get(entityTypeId);
    if (cached) return cached;
    const typeMeta = typeMetaCache.get(entityTypeId);
    if (!typeMeta) {
      // Every entityTypeId reaching this point came from a row the validation
      // loop above already accepted, which always populates typeMetaCache for
      // that type first — this should be unreachable. Failing loudly here
      // instead of falling back to `?? []` matters because an empty
      // sensitivity map makes redactFields redact nothing: a silent fallback
      // would fail OPEN on a security-sensitive property (PII/financial
      // fields would leak into the outbox unredacted).
      throw new EntityError("ENTITY_TYPE_NOT_FOUND", { entityTypeId });
    }
    const map = buildSensitivityMap(typeMeta.allFields);
    sensitivityByType.set(entityTypeId, map);
    return map;
  }
  const outboxRows = rows.flatMap((row, idx) => {
    const events: Array<EntityCreatedEvent | EntityAssignedEvent> = [
      buildEntityCreatedPayload(
        tenantId,
        row.id,
        row.entityTypeId,
        redactFields(
          row.fields as Record<string, unknown>,
          getSensitivityMap(row.entityTypeId),
        ),
        row.createdBy,
        auditMeta[idx]?.depth,
      ),
    ];
    if (row.assignedTo !== null) {
      events.push(
        buildEntityAssignedPayload(
          tenantId,
          row.id,
          row.entityTypeId,
          row.assignedTo,
          resolveAssignedBy(auditMeta[idx]?.actorId, row.createdBy),
          auditMeta[idx]?.depth,
        ),
      );
    }
    return events;
  });
  if (outboxRows.length > 0) {
    await db.insert(outboxEvents).values(
      outboxRows.map((payload) => ({
        tenantId,
        eventType: payload.eventType,
        version: 1,
        payload,
      })),
    );
  }

  await Promise.all(
    rows
      .filter((row) => row.dueDate !== null)
      .map((row) =>
        rescheduleDueDate(
          db,
          tenantId,
          row.id,
          row.entityTypeId,
          null,
          row.dueDate,
        ),
      ),
  );

  // Fire audit hooks for each created entity
  for (const [idx, row] of rows.entries()) {
    const meta = auditMeta[idx];
    if (!meta) continue;
    await fireEntityAuditHook({
      db,
      tenantId,
      actorId: meta.createdBy ?? "system",
      actorType: meta.createdBy !== null ? "user" : "system",
      resourceType: meta.entityTypeName,
      resourceId: row.id,
      action: "created",
      beforeSnapshot: null,
      afterSnapshot: row.fields as Record<string, unknown>,
      entityFields: meta.entityFields,
    });
  }

  logger.info(
    { tenantId, count: created.length, errorCount: errors.length },
    "Bulk create completed",
  );

  return { created, errors };
}

export async function bulkUpdateEntities(
  db: DbOrTx,
  tenantId: string,
  updates: Array<{ id: string; input: UpdateEntityInput }>,
): Promise<BulkUpdateResult> {
  const updated: EntityInstance[] = [];
  const errors: BulkUpdateResult["errors"] = [];
  // Collected across all items and inserted once after Promise.all, instead
  // of one insert per item (#126 review: bulkCreateEntities already batches
  // its outbox rows; this matches that pattern instead of doing N round trips).
  const assignedOutboxRows: Array<
    | {
        tenantId: string;
        eventType: "entity.assigned";
        version: 1;
        payload: EntityAssignedEvent;
      }
    | {
        tenantId: string;
        eventType: "entity.unassigned";
        version: 1;
        payload: EntityUnassignedEvent;
      }
  > = [];

  // Fetch all rows in one query instead of one SELECT per item (#196 N+1) —
  // mirrors bulkSetState's foundMap pattern below. Per-row UPDATEs still
  // happen individually since each item's `fields`/`assignedTo` payload is
  // heterogeneous (unlike bulkSetState's small set of distinct target
  // states, which groups into one UPDATE per state) — batching those would
  // need a VALUES-based multi-row UPDATE not used anywhere else in this
  // file, so this fixes the read side only, per the confirmed-real half of
  // #196.
  // Items that write fields rewrite the whole column from this read, so the rows are locked here, in
  // one statement and in id order: two overlapping bulk updates lock in the same order and cannot
  // deadlock, and a table written meanwhile by another writer is not undone (#1259).
  const existingQuery =
    updates.length > 0
      ? db
          .select()
          .from(entityInstances)
          .where(
            and(
              inArray(
                entityInstances.id,
                updates.map((u) => u.id),
              ),
              eq(entityInstances.tenantId, tenantId),
              isNull(entityInstances.deletedAt),
            ),
          )
          .orderBy(entityInstances.id)
      : null;
  const existingRows =
    existingQuery === null
      ? []
      : await (updates.some((u) => u.input.fields !== undefined)
          ? existingQuery.for("update")
          : existingQuery);
  const existingMap = new Map(existingRows.map((r) => [r.id, r]));

  await Promise.all(
    updates.map(async ({ id, input }, i) => {
      const existing = existingMap.get(id);

      if (!existing) {
        errors.push({ index: i, id, code: "ENTITY_NOT_FOUND" });
        return;
      }

      if (input.fields !== undefined) {
        try {
          validateReservedFieldNames(input.fields);
        } catch (err) {
          if (err instanceof ValidationError) {
            logger.warn(
              {
                tenantId,
                instanceId: id,
                actorId: input.actorId,
                index: i,
                reservedFields: err.fields.map((f) => f.field),
              },
              "Security: attempt to bulk update reserved internal field blocked",
            );
            errors.push({
              index: i,
              id,
              code: "VALIDATION_ERROR",
              fields: err.fields,
            });
            return;
          }
          throw err;
        }

        const readOnlyErrors = await checkCopiedFieldsReadOnly(
          db,
          tenantId,
          existing.workflowId,
          existing.sourceSystem ?? null,
          (existing.fields ?? {}) as Record<string, unknown>,
          input.fields,
        );
        if (readOnlyErrors.length > 0) {
          errors.push({
            index: i,
            id,
            code: "VALIDATION_ERROR",
            fields: readOnlyErrors,
          });
          return;
        }

        const partialSchema = await getValidationSchema(
          db,
          existing.entityTypeId,
          tenantId,
          "update",
        );
        const partialResult = partialSchema.safeParse(input.fields, {
          reportInput: true,
        });
        if (!partialResult.success) {
          errors.push({
            index: i,
            id,
            code: "VALIDATION_ERROR",
            fields: transformZodErrors(partialResult.error),
          });
          return;
        }

        const merged = {
          ...(existing.fields as Record<string, unknown>),
          ...(partialResult.data as Record<string, unknown>),
        };
        const fullSchema = await getValidationSchema(
          db,
          existing.entityTypeId,
          tenantId,
          "create",
        );
        const fullResult = fullSchema.safeParse(merged, { reportInput: true });
        if (!fullResult.success) {
          errors.push({
            index: i,
            id,
            code: "VALIDATION_ERROR",
            fields: transformZodErrors(fullResult.error),
          });
          return;
        }

        const entityType = await loadEntityType(
          db,
          existing.entityTypeId,
          tenantId,
        );
        const crossErrors = runCrossFieldValidators(
          entityType.name,
          fullResult.data as Record<string, unknown>,
          "update",
        );
        if (crossErrors.length > 0) {
          errors.push({
            index: i,
            id,
            code: "VALIDATION_ERROR",
            fields: crossErrors,
          });
          return;
        }

        const allFields = await loadEntityFields(
          db,
          existing.entityTypeId,
          tenantId,
        );
        const tableErrors = bulkLineItemErrors(
          allFields,
          input.fields,
          "update",
        );
        if (tableErrors.length > 0) {
          errors.push({
            index: i,
            id,
            code: "VALIDATION_ERROR",
            fields: tableErrors,
          });
          return;
        }
        // Same as updateEntity: keys the type doesn't define survive the edit.
        const fieldsWithFormulas = await applyFormulaFields(allFields, {
          ...(existing.fields as Record<string, unknown>),
          ...(fullResult.data as Record<string, unknown>),
        });

        const updateValues: Partial<typeof entityInstances.$inferInsert> = {
          fields: fieldsWithFormulas,
          updatedAt: new Date(),
        };
        if (input.assignedTo !== undefined) {
          updateValues.assignedTo = input.assignedTo;
        }
        if (input.dueDate !== undefined) {
          if (input.dueDate) {
            const dueDateErrors = validateDueDateEdit(input.dueDate, existing);
            if (dueDateErrors.length > 0) {
              errors.push({
                index: i,
                id,
                code: "VALIDATION_ERROR",
                fields: dueDateErrors,
              });
              return;
            }
          }
          updateValues.dueDate = input.dueDate ? new Date(input.dueDate) : null;
        }
        try {
          checkEditKeepsMandatoryValues(
            tenantId,
            existing,
            fieldsWithFormulas["title"],
            updateValues.dueDate,
            "bulkUpdateEntities",
          );
        } catch (err) {
          if (!(err instanceof ValidationError)) throw err;
          errors.push({
            index: i,
            id,
            code: "VALIDATION_ERROR",
            fields: err.fields,
          });
          return;
        }

        const [row] = await db
          .update(entityInstances)
          .set(updateValues)
          .where(
            and(
              eq(entityInstances.id, id),
              eq(entityInstances.tenantId, tenantId),
            ),
          )
          .returning();

        if (row) {
          updated.push(await rowToShapedInstance(db, tenantId, row));
          if (
            row.assignedTo !== null &&
            row.assignedTo !== existing.assignedTo
          ) {
            assignedOutboxRows.push({
              tenantId,
              eventType: "entity.assigned",
              version: 1,
              payload: buildEntityAssignedPayload(
                tenantId,
                row.id,
                row.entityTypeId,
                row.assignedTo,
                resolveAssignedBy(input.actorId, row.createdBy),
                input.depth,
              ),
            });
          }
          // See the singular updateEntity's identical comment above.
          if (
            existing.assignedTo !== null &&
            row.assignedTo !== existing.assignedTo
          ) {
            assignedOutboxRows.push({
              tenantId,
              eventType: "entity.unassigned",
              version: 1,
              payload: buildEntityUnassignedPayload(
                tenantId,
                row.id,
                row.entityTypeId,
                existing.assignedTo,
                input.actorId ?? null,
                input.depth,
              ),
            });
          }
          if (input.dueDate !== undefined) {
            await rescheduleDueDate(
              db,
              tenantId,
              row.id,
              row.entityTypeId,
              existing.dueDate,
              row.dueDate,
            );
          }
          const snapshots = await auditSnapshotsFor(
            db,
            tenantId,
            existing.entityTypeId,
            existing.fields as Record<string, unknown>,
            row.fields as Record<string, unknown>,
          );
          await fireEntityAuditHook({
            db,
            tenantId,
            actorId: input.actorId ?? "system",
            actorType:
              input.actorType ??
              (input.actorId !== undefined ? "user" : "system"),
            resourceType: entityType.name,
            resourceId: id,
            action: "updated",
            beforeSnapshot: withDueDateChange(
              snapshots,
              existing.dueDate,
              row.dueDate,
            ).before,
            afterSnapshot: withDueDateChange(
              snapshots,
              existing.dueDate,
              row.dueDate,
            ).after,
            entityFields: allFields.map((f) => ({
              name: f.name,
              sensitivity: f.sensitivity,
            })),
          });
        }
      } else if (
        input.assignedTo !== undefined ||
        input.dueDate !== undefined
      ) {
        const updateValues: Partial<typeof entityInstances.$inferInsert> = {
          updatedAt: new Date(),
        };
        if (input.assignedTo !== undefined) {
          updateValues.assignedTo = input.assignedTo;
        }
        if (input.dueDate !== undefined) {
          if (input.dueDate) {
            const dueDateErrors = validateDueDateEdit(input.dueDate, existing);
            if (dueDateErrors.length > 0) {
              errors.push({
                index: i,
                id,
                code: "VALIDATION_ERROR",
                fields: dueDateErrors,
              });
              return;
            }
          }
          updateValues.dueDate = input.dueDate ? new Date(input.dueDate) : null;
        }
        try {
          checkEditKeepsMandatoryValues(
            tenantId,
            existing,
            (existing.fields as Record<string, unknown>)["title"],
            updateValues.dueDate,
            "bulkUpdateEntities",
          );
        } catch (err) {
          if (!(err instanceof ValidationError)) throw err;
          errors.push({
            index: i,
            id,
            code: "VALIDATION_ERROR",
            fields: err.fields,
          });
          return;
        }
        const [row] = await db
          .update(entityInstances)
          .set(updateValues)
          .where(
            and(
              eq(entityInstances.id, id),
              eq(entityInstances.tenantId, tenantId),
            ),
          )
          .returning();

        if (row) {
          updated.push(await rowToShapedInstance(db, tenantId, row));
          if (
            row.assignedTo !== null &&
            row.assignedTo !== existing.assignedTo
          ) {
            assignedOutboxRows.push({
              tenantId,
              eventType: "entity.assigned",
              version: 1,
              payload: buildEntityAssignedPayload(
                tenantId,
                row.id,
                row.entityTypeId,
                row.assignedTo,
                resolveAssignedBy(input.actorId, row.createdBy),
                input.depth,
              ),
            });
          }
          // See the singular updateEntity's identical comment above.
          if (
            existing.assignedTo !== null &&
            row.assignedTo !== existing.assignedTo
          ) {
            assignedOutboxRows.push({
              tenantId,
              eventType: "entity.unassigned",
              version: 1,
              payload: buildEntityUnassignedPayload(
                tenantId,
                row.id,
                row.entityTypeId,
                existing.assignedTo,
                input.actorId ?? null,
                input.depth,
              ),
            });
          }
          if (input.dueDate !== undefined) {
            await rescheduleDueDate(
              db,
              tenantId,
              row.id,
              row.entityTypeId,
              existing.dueDate,
              row.dueDate,
            );
          }
          // Load entity type for audit — not needed for the fields update path
          // above (entityType is already available there) but needed here.
          const [bulkEntityType, bulkAllFields] = await Promise.all([
            loadEntityType(db, existing.entityTypeId, tenantId),
            loadEntityFields(db, existing.entityTypeId, tenantId),
          ]);
          const snapshots = await auditSnapshotsFor(
            db,
            tenantId,
            existing.entityTypeId,
            existing.fields as Record<string, unknown>,
            row.fields as Record<string, unknown>,
          );
          await fireEntityAuditHook({
            db,
            tenantId,
            actorId: input.actorId ?? "system",
            actorType:
              input.actorType ??
              (input.actorId !== undefined ? "user" : "system"),
            resourceType: bulkEntityType.name,
            resourceId: id,
            action: "updated",
            beforeSnapshot: withDueDateChange(
              snapshots,
              existing.dueDate,
              row.dueDate,
            ).before,
            afterSnapshot: withDueDateChange(
              snapshots,
              existing.dueDate,
              row.dueDate,
            ).after,
            entityFields: bulkAllFields.map((f) => ({
              name: f.name,
              sensitivity: f.sensitivity,
            })),
          });
        }
      } else {
        updated.push(await rowToShapedInstance(db, tenantId, existing));
      }
    }),
  );

  if (assignedOutboxRows.length > 0) {
    await db.insert(outboxEvents).values(assignedOutboxRows);
  }

  logger.info(
    { tenantId, count: updated.length, errorCount: errors.length },
    "Bulk update completed",
  );

  return { updated, errors };
}

export type StateChangeClassifier = (
  transitionsBetween: ReadonlyArray<{ outcome: string | null | undefined }>,
  targetIsTerminal: boolean,
) => { deciding: boolean; outcome: string | null };

export async function bulkSetState(
  db: DbOrTx,
  tenantId: string,
  items: Array<{ id: string; state: string }>,
  actorId?: string,
  classifyStateChange?: StateChangeClassifier,
): Promise<BulkSetStateResult> {
  if (items.length === 0) return { updatedIds: [], errors: [] };

  const ids = items.map((item) => item.id);

  // Load all matching instances in one query to verify tenant ownership.
  // Also fetch entityTypeId, currentState and workflowId for audit hooks and
  // the workflow_events/outbox writes below (#127 — this was previously a
  // silent state side-door with no audit trail and no automation trigger).
  const existing = await db
    .select({
      id: entityInstances.id,
      entityTypeId: entityInstances.entityTypeId,
      currentState: entityInstances.currentState,
      workflowId: entityInstances.workflowId,
    })
    .from(entityInstances)
    .where(
      and(
        inArray(entityInstances.id, ids),
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
      ),
    );

  const foundMap = new Map(existing.map((r) => [r.id, r]));
  const foundIds = new Set(existing.map((r) => r.id));

  const errors: BulkSetStateResult["errors"] = [];
  // Carries each item's ORIGINAL `items` array index alongside it, rather
  // than deriving the index later from a `Map` keyed by id — a Map keyed by
  // id collapses to the LAST occurrence if the same id appears twice in one
  // batch (nothing rejects duplicate ids upstream), which would report the
  // wrong index for an earlier occurrence's error.
  const validItems: Array<{
    id: string;
    state: string;
    originalIndex: number;
  }> = [];

  for (const [i, item] of items.entries()) {
    if (!foundIds.has(item.id)) {
      errors.push({ index: i, id: item.id, code: "ENTITY_NOT_FOUND" });
    } else {
      validItems.push({ ...item, originalIndex: i });
    }
  }

  if (validItems.length === 0) return { updatedIds: [], errors };

  // #160 — mirrors updateEntity's validation: a child ticket (inherits its
  // parent's workflowId) must be restricted to the fixed
  // open/in-progress/closed set, not validated against the PARENT's full
  // workflow_states. One batched entity_relations lookup across all ids in
  // the batch, not a per-item getParentId call.
  const childIds = new Set(
    (
      await db
        .select({ fromInstanceId: entityRelations.fromInstanceId })
        .from(entityRelations)
        .where(
          and(
            eq(entityRelations.tenantId, tenantId),
            inArray(
              entityRelations.fromInstanceId,
              validItems.map((item) => item.id),
            ),
            eq(entityRelations.relationType, "child_of"),
            isNull(entityRelations.deletedAt),
          ),
        )
    ).map((r) => r.fromInstanceId),
  );

  // Validate each item's target state against ITS OWN bound workflow's
  // workflow_states, not a single flat set across the whole batch: items in
  // this call may belong to different workflows, and a state name valid in
  // one could be invalid in another. One batched lookup keyed on distinct
  // workflowIds present in validItems (excluding child tickets, which never
  // consult workflow_states), not per-item.
  const workflowIds = [
    ...new Set(
      validItems
        .filter((item) => !childIds.has(item.id))
        .map((item) => foundMap.get(item.id)?.workflowId)
        .filter((w): w is string => !!w),
    ),
  ];
  const statesByWorkflow = new Map<string, Set<string>>();
  const terminalByWorkflow = new Map<string, Set<string>>();
  if (workflowIds.length > 0) {
    const stateRows = await db
      .select({
        workflowId: workflowStates.workflowId,
        name: workflowStates.name,
        isTerminal: workflowStates.isTerminal,
      })
      .from(workflowStates)
      .where(
        and(
          inArray(workflowStates.workflowId, workflowIds),
          eq(workflowStates.tenantId, tenantId),
        ),
      );
    for (const r of stateRows) {
      const set = statesByWorkflow.get(r.workflowId) ?? new Set<string>();
      set.add(r.name);
      statesByWorkflow.set(r.workflowId, set);
      if (r.isTerminal) {
        const termSet =
          terminalByWorkflow.get(r.workflowId) ?? new Set<string>();
        termSet.add(r.name);
        terminalByWorkflow.set(r.workflowId, termSet);
      }
    }
  }

  const lockedIds = await lockedWorkflowIds(db, tenantId, [
    ...new Set(
      validItems
        .map((item) => foundMap.get(item.id)?.workflowId)
        .filter((w): w is string => !!w),
    ),
  ]);
  const stateValidatedItems: Array<{ id: string; state: string }> = [];
  for (const item of validItems) {
    if (childIds.has(item.id)) {
      if (!CHILD_TICKET_STATES.includes(item.state)) {
        errors.push({
          index: item.originalIndex,
          id: item.id,
          code: "INVALID_STATE",
        });
        continue;
      }
      const childWorkflowId = foundMap.get(item.id)?.workflowId;
      if (
        childWorkflowId &&
        lockedIds.has(childWorkflowId) &&
        item.state !== foundMap.get(item.id)?.currentState &&
        (await workflowHasStateNamed(db, tenantId, childWorkflowId, item.state))
      ) {
        errors.push({
          index: item.originalIndex,
          id: item.id,
          code: "STATE_CHANGE_NOT_ALLOWED",
        });
        continue;
      }
      // #1694: a workflow may declare a step under one of these names.
      if (childWorkflowId) {
        await lockStateForEntry(db, tenantId, childWorkflowId, item.state);
      }
      stateValidatedItems.push(item);
      continue;
    }
    const workflowId = foundMap.get(item.id)?.workflowId;
    if (
      workflowId &&
      lockedIds.has(workflowId) &&
      item.state !== foundMap.get(item.id)?.currentState
    ) {
      errors.push({
        index: item.originalIndex,
        id: item.id,
        code: "STATE_CHANGE_NOT_ALLOWED",
      });
      continue;
    }
    if (
      workflowId &&
      (!statesByWorkflow.get(workflowId)?.has(item.state) ||
        !(await lockStateForEntry(db, tenantId, workflowId, item.state)))
    ) {
      errors.push({
        index: item.originalIndex,
        id: item.id,
        code: "INVALID_STATE",
      });
      continue;
    }
    stateValidatedItems.push(item);
  }

  if (stateValidatedItems.length === 0) return { updatedIds: [], errors };

  // Group by target state — one UPDATE per unique state value
  const byState = new Map<string, string[]>();
  for (const item of stateValidatedItems) {
    const bucket = byState.get(item.state) ?? [];
    bucket.push(item.id);
    byState.set(item.state, bucket);
  }

  // R5: batch-load declared transitions for affected workflows so bulk state changes classify
  // outcomes the same way overrideWorkflowState does, without N+1 queries.
  const transitionsByEdge = new Map<
    string,
    Array<{ outcome: string | null }>
  >();
  if (classifyStateChange) {
    const changedWorkflowIds = [
      ...new Set(
        stateValidatedItems
          .map((item) => {
            const prior = foundMap.get(item.id);
            return prior?.workflowId && prior.currentState !== item.state
              ? prior.workflowId
              : null;
          })
          .filter((w): w is string => !!w),
      ),
    ];
    if (changedWorkflowIds.length > 0) {
      const transitionRows = await db
        .select({
          workflowId: workflowTransitions.workflowId,
          fromState: workflowTransitions.fromState,
          toState: workflowTransitions.toState,
          outcome: workflowTransitions.outcome,
        })
        .from(workflowTransitions)
        .where(
          and(
            inArray(workflowTransitions.workflowId, changedWorkflowIds),
            eq(workflowTransitions.tenantId, tenantId),
          ),
        );
      for (const t of transitionRows) {
        const key = `${t.workflowId}\0${t.fromState}\0${t.toState}`;
        const list = transitionsByEdge.get(key) ?? [];
        list.push({ outcome: t.outcome ?? null });
        transitionsByEdge.set(key, list);
      }
    }
  }

  const updatedIds: string[] = [];
  const workflowEventRows: Array<typeof workflowEvents.$inferInsert> = [];
  const outboxRows: Array<{
    tenantId: string;
    eventType: "workflow.transitioned";
    version: 1;
    payload: Record<string, unknown>;
  }> = [];
  const occurredAt = new Date();

  for (const [state, stateIds] of byState) {
    const rows = await db
      .update(entityInstances)
      .set({ currentState: state, updatedAt: new Date() })
      .where(
        and(
          inArray(entityInstances.id, stateIds),
          eq(entityInstances.tenantId, tenantId),
        ),
      )
      .returning({ id: entityInstances.id });

    updatedIds.push(...rows.map((r) => r.id));

    for (const row of rows) {
      const prior = foundMap.get(row.id);
      if (!prior?.workflowId || prior.currentState === state) {
        continue;
      }
      const classified = classifyStateChange
        ? classifyStateChange(
            transitionsByEdge.get(
              `${prior.workflowId}\0${prior.currentState}\0${state}`,
            ) ?? [],
            terminalByWorkflow.get(prior.workflowId)?.has(state) ?? false,
          )
        : null;
      workflowEventRows.push({
        tenantId,
        instanceId: row.id,
        workflowId: prior.workflowId,
        fromState: prior.currentState,
        toState: state,
        triggeredBy: "user",
        actorId: actorId ?? null,
        comment: `State set directly to ${state}`,
        metadata: {
          type: "direct-set",
          ...(classified !== null
            ? {
                deciding: classified.deciding,
                ...(classified.outcome ? { outcome: classified.outcome } : {}),
              }
            : {}),
        },
      });
      outboxRows.push({
        tenantId,
        eventType: "workflow.transitioned",
        version: 1,
        payload: {
          eventType: "workflow.transitioned",
          version: 1,
          tenantId,
          instanceId: row.id,
          entityTypeId: prior.entityTypeId,
          workflowId: prior.workflowId,
          fromState: prior.currentState,
          toState: state,
          triggeredBy: "user",
          actorId: actorId ?? null,
          occurredAt: occurredAt.toISOString(),
          ...(classified?.outcome ? { outcome: classified.outcome } : {}),
        },
      });
    }
  }

  if (workflowEventRows.length > 0) {
    await db.insert(workflowEvents).values(workflowEventRows);
  }
  if (outboxRows.length > 0) {
    await db.insert(outboxEvents).values(outboxRows);
  }

  // Fire audit hooks for each successfully transitioned entity.
  // Cache entity type metadata by entityTypeId to avoid N+1 queries.
  const typeCache = new Map<
    string,
    {
      name: string;
      fields: Array<{ name: string; sensitivity: AuditFieldSensitivity }>;
    }
  >();

  for (const item of stateValidatedItems) {
    const prior = foundMap.get(item.id);
    if (!prior) continue;

    if (!typeCache.has(prior.entityTypeId)) {
      const [et, ef] = await Promise.all([
        loadEntityType(db, prior.entityTypeId, tenantId),
        loadEntityFields(db, prior.entityTypeId, tenantId),
      ]);
      typeCache.set(prior.entityTypeId, {
        name: et.name,
        fields: ef.map((f) => ({ name: f.name, sensitivity: f.sensitivity })),
      });
    }

    const cached = typeCache.get(prior.entityTypeId);
    if (!cached) continue;

    await fireEntityAuditHook({
      db,
      tenantId,
      actorId: actorId ?? "system",
      actorType: actorId !== undefined ? "user" : "system",
      resourceType: cached.name,
      resourceId: item.id,
      action: "transitioned",
      beforeSnapshot: { currentState: prior.currentState },
      afterSnapshot: { currentState: item.state },
      entityFields: cached.fields,
    });
  }

  logger.info(
    { tenantId, count: updatedIds.length, errorCount: errors.length },
    "Bulk state-set completed",
  );

  return { updatedIds, errors };
}

export async function setEntityState(
  db: DbOrTx,
  tenantId: string,
  instanceId: string,
  state: string,
  actorId?: string,
): Promise<EntityInstance> {
  const [existing] = await db
    .select({
      id: entityInstances.id,
      entityTypeId: entityInstances.entityTypeId,
      currentState: entityInstances.currentState,
      workflowId: entityInstances.workflowId,
    })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
        isNull(entityInstances.deletedAt),
      ),
    )
    .limit(1);

  if (!existing) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

  // #160 — mirrors updateEntity's existing workflow_states validation (both
  // branches: the child-ticket fixed-state-list check AND the workflow_states
  // lookup). This direct state-set previously accepted any string, letting an
  // admin/agent push an entity into an undefined state name — or, for a child
  // ticket, into a state outside its restricted open/in-progress/closed set
  // (children inherit their parent's workflowId, so without this check they'd
  // validate against the PARENT's full workflow states instead).
  const isChildTicket = (await getParentId(db, tenantId, instanceId)) !== null;
  if (isChildTicket) {
    if (!CHILD_TICKET_STATES.includes(state)) {
      throw new ValidationError([
        {
          field: "state",
          code: "invalid",
          message: `Child ticket state must be one of: ${CHILD_TICKET_STATES.join(", ")}`,
        },
      ]);
    }
    await assertDirectStateWriteAllowed(
      db,
      tenantId,
      instanceId,
      existing,
      state,
      true,
    );
    if (existing.workflowId) {
      await lockStateForEntry(db, tenantId, existing.workflowId, state);
    }
  } else if (existing.workflowId) {
    await assertDirectStateWriteAllowed(
      db,
      tenantId,
      instanceId,
      existing,
      state,
      false,
    );
    const states = await db
      .select({ name: workflowStates.name })
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.workflowId, existing.workflowId),
          eq(workflowStates.tenantId, tenantId),
        ),
      );
    const validStates = states.map((s) => s.name);
    if (
      !validStates.includes(state) ||
      !(await lockStateForEntry(db, tenantId, existing.workflowId, state))
    ) {
      throw new ValidationError([
        {
          field: "state",
          code: "invalid",
          message: `Invalid state '${state}' for the workflow. Valid states are: ${validStates.join(", ")}`,
        },
      ]);
    }
  }

  const [row] = await db
    .update(entityInstances)
    .set({ currentState: state, updatedAt: new Date() })
    .where(
      and(
        eq(entityInstances.id, instanceId),
        eq(entityInstances.tenantId, tenantId),
      ),
    )
    .returning();

  if (!row) throw new EntityError("ENTITY_NOT_FOUND", { instanceId });

  logger.info({ tenantId, instanceId, state }, "Entity state set");

  // #127 — this direct state-set previously wrote no workflow_events row and
  // no outbox event, making it a silent side-door around executeTransition's
  // audit trail and automation triggers. Mirrors the existing accepted
  // pattern for direct currentState writes in updateEntity() above.
  if (existing.workflowId && existing.currentState !== state) {
    await db.insert(workflowEvents).values({
      tenantId,
      instanceId,
      workflowId: existing.workflowId,
      fromState: existing.currentState,
      toState: state,
      triggeredBy: "user",
      actorId: actorId ?? null,
      comment: `State set directly to ${state}`,
      metadata: { type: "direct-set" },
    });

    await db.insert(outboxEvents).values({
      tenantId,
      eventType: "workflow.transitioned",
      version: 1,
      payload: {
        eventType: "workflow.transitioned",
        version: 1,
        tenantId,
        instanceId,
        entityTypeId: existing.entityTypeId,
        workflowId: existing.workflowId,
        fromState: existing.currentState,
        toState: state,
        triggeredBy: "user",
        actorId: actorId ?? null,
        occurredAt: new Date().toISOString(),
      },
    });
  }

  const [entityType, allFields] = await Promise.all([
    loadEntityType(db, existing.entityTypeId, tenantId),
    loadEntityFields(db, existing.entityTypeId, tenantId),
  ]);

  await fireEntityAuditHook({
    db,
    tenantId,
    actorId: actorId ?? "system",
    actorType: actorId !== undefined ? "user" : "system",
    resourceType: entityType.name,
    resourceId: instanceId,
    action: "transitioned",
    beforeSnapshot: { currentState: existing.currentState },
    afterSnapshot: { currentState: state },
    entityFields: allFields.map((f) => ({
      name: f.name,
      sensitivity: f.sensitivity,
    })),
  });

  return rowToShapedInstance(db, tenantId, row, true);
}
