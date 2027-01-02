/**
 * @platform/audit
 *
 * Append-only audit log for all entity mutations.
 * Writes to `admin_audit_log` in the same DB transaction as the mutation.
 *
 * PII invariant: before_snapshot and after_snapshot are redacted using the
 * same `redactMetadata` + `buildSensitivityMap` logic as the workflow engine.
 * This ensures that sensitive field values are never stored verbatim in the
 * audit log, even if they appear in entity field values.
 *
 * Usage:
 *   await writeAuditEntry(tx, {
 *     tenantId, actorId, actorType: 'user',
 *     resourceType: 'ticket', resourceId: instance.id,
 *     action: 'created',
 *     afterSnapshot: instance.fields,
 *     entityFields: allFields,  // for redaction
 *   });
 *
 * Call this inside the same transaction as the entity mutation.
 */

import {
  eq,
  desc,
  and,
  ne,
  or,
  isNotNull,
  gte,
  lte,
  lt,
  inArray,
  sql,
} from "drizzle-orm";
import type { DbOrTx } from "@platform/db";
import { adminAuditLog } from "@platform/db";
import { logger } from "@platform/logger";
import { scrubAuditLogPersonIdentifiers } from "./person-identifiers.js";
import {
  redactMetadata,
  buildSensitivityMap,
  type FieldSensitivity,
} from "@platform/workflow-engine";

export { auditResourceId } from "./resource-id.js";

export {
  ALL_AUDIT_ACTIONS,
  classifyOutcome,
  actionsForOutcome,
  type AuditOutcome,
} from "./outcome.js";
import { actionsForOutcome, type AuditOutcome } from "./outcome.js";
export {
  classifyRequestKind,
  actionsForRequestKind,
  type AuditRequestKind,
} from "./request-kind.js";
import {
  actionsForRequestKind,
  type AuditRequestKind,
} from "./request-kind.js";

/** Every actor type. The GET /admin/audit filter and the OpenAPI spec read this list too (#1576). */
export const ALL_AUDIT_ACTOR_TYPES = [
  "user",
  "api_key",
  "service",
  "system",
] as const;
export type AuditActorType = (typeof ALL_AUDIT_ACTOR_TYPES)[number];
export type AuditAction =
  | "created"
  | "updated"
  | "deleted"
  | "transitioned"
  | "restored"
  | "purge.completed"
  | "purge.failed"
  // ADR-012 Phase C, spec R6/R7 — third-party API tag-resolution outcomes and
  // the tagging-driven auto-grant rate cap. Interim sink until Phase F's
  // Access Logs screen exists to read these (see the Phase C spec's §C
  // "new schema" row) — no new table, just new action strings.
  | "tag.resolved_existing_access"
  | "tag.auto_granted"
  | "tag.access_request_created"
  | "tag.fallback"
  | "tag.resolution_failed"
  | "tag.misuse_rate_capped"
  // ADR-012 Phase D, spec R5 — an AV scan quarantining or failing a file
  // backing a bound third-party attachment. DB CHECK constraint extended in
  // the SAME migration that adds these (0077) -- see that file's comment for
  // why this is a hard rule now, not a suggestion (Phase C's B1 incident).
  | "attachment.quarantined"
  | "attachment.scan_failed"
  // ADR-012 Phase E, spec R3 — third-party status-transition attempts,
  // migration 0080_admin_audit_log_transition_actions.sql extends the DB
  // CHECK constraint in the same commit.
  | "transition.executed"
  | "transition.access_denied"
  // ADR-012 Phase F, spec AC4 — retrofits comments.ts/children.ts/
  // attachments-reference.ts (previously unaudited) onto the same
  // atomic-write pattern transitions.ts established. Migration
  // 0081_admin_audit_log_comment_child_attachment_actions.sql extends the
  // DB CHECK constraint in the same commit.
  | "comment.created"
  | "comment.access_denied"
  | "child.created"
  | "child.access_denied"
  | "attachment.referenced"
  | "attachment.reference_denied"
  // Phase F follow-up, migration 0089 — read endpoints previously wrote no
  // audit trail at all. Written on success ("viewed"/"listed") and on an
  // actual ACL denial ("view_denied"/"download_denied") only, never on a
  // genuinely-missing resource, mirroring every write action's own
  // existence-oracle convention (security.md 404-not-403).
  | "ticket.viewed"
  | "ticket.view_denied"
  | "ticket.listed"
  | "workflow.listed"
  | "workflow_fields.listed"
  | "attachment.downloaded"
  | "attachment.download_denied"
  // docs/specs/oncall-routing.md T4/T12-T14 — resolve_oncall automation
  // action outcomes. Migration 0095_admin_audit_log_oncall_actions.sql
  // extends the DB CHECK constraint in the same commit.
  | "oncall.auto_assigned"
  | "oncall.no_schedule"
  | "oncall.skipped_explicit_assignee"
  // docs/specs/oncall-routing.md T36/R1c — label assignment/removal.
  // Migration 0098_admin_audit_log_label_actions.sql extends the DB CHECK
  // constraint in the same commit.
  | "label.assigned"
  | "label.removed"
  // docs/specs/oncall-routing.md T22/R16-R18 — dispatch_severity_notification
  // outcomes. Migration 0100_admin_audit_log_notification_actions.sql
  // extends the DB CHECK constraint in the same commit.
  | "notification.dispatched"
  | "notification.channel_failed"
  // docs/specs/temporal-scheduler.md T3, docs/temporal-scheduler-design.md
  // §1.4 — schedule rule execution outcomes. Migration
  // 0103_admin_audit_log_schedule_actions.sql extends the DB CHECK
  // constraint in the same commit. rule_paused covers both a manual admin
  // pause and the auto-pause-on-stale-owner/repeated-failure mechanism
  // (distinguished by a metadata reason field, not a separate action).
  | "schedule.ticket_created"
  | "schedule.execution_failed"
  | "schedule.execution_skipped"
  | "schedule.rule_paused"
  | "schedule.rule_resumed"
  | "schedule.rule_archived"
  // Written by Superset (standalone, Stage 2) through
  // record_reporting_audit() — migration 0115_reporting_audit_trail.sql —
  // for every query an analyst runs and every export they take. Listed here
  // so every action the DB CHECK constraint admits has a classification when
  // the audit log is read back (third-party access logs, retention rollup).
  | "reporting.query_executed"
  | "reporting.exported"
  // Written by the reporting API for embedded dashboards: a guest pass
  // minted, and a dashboard request refused by role (a customer asking for
  // the tenant-wide dashboard). Together they answer "who viewed which
  // reporting dashboards, and when".
  | "reporting.guest_token_issued"
  | "reporting.guest_token_denied"
  // #638 — entity-list exports (sync and async), migration 0127 extends the
  // DB CHECK constraint in the same commit.
  | "export.requested"
  | "export.completed"
  | "export.failed"
  // #693 — who fetched a finished async export's download URL, and a
  // same-tenant poll the PII check refused. Migration 0131 extends the DB
  // CHECK constraint in the same commit.
  | "export.downloaded"
  | "export.download_denied"
  // docs/specs/org-directory.md — admin-triggered org-directory sync outcome
  // (PR722 review finding: a failed admin-triggered write needs a durable
  // audit record, not just a logger.error line). "already_running" is
  // intentionally not audited -- routine steady state, not an admin action
  // that went wrong. Migration 0134 replaces 0130's bare "sync_failed" with
  // these resource.verb values (#745, #754).
  | "org_directory.sync_completed"
  | "org_directory.sync_failed"
  // docs/specs/multi-org-sandbox.md T7 — sandbox provisioning job outcomes,
  // audited under the newly-created tenant's own id (job-level, like
  // export.completed/export.failed — not one entry per seeded account).
  // Migration 0136_admin_audit_log_sandbox_provisioning_actions.sql extends
  // the DB CHECK constraint in the same commit.
  | "sandbox.provisioning_completed"
  | "sandbox.provisioning_failed"
  // docs/specs/multi-org-sandbox.md T13 — sandbox reset job outcomes, same job-level
  // convention as sandbox.provisioning_completed/.failed above. Migration
  // 0138_admin_audit_log_sandbox_reset_actions.sql extends the DB CHECK constraint in the
  // same commit.
  | "sandbox.reset_completed"
  | "sandbox.reset_failed"
  // docs/specs/multi-org-sandbox.md T15 — sandbox delete job outcomes, same job-level
  // convention as sandbox.reset_completed/.failed above. Migration
  // 0139_admin_audit_log_sandbox_delete_actions.sql extends the DB CHECK constraint in the
  // same commit.
  | "sandbox.delete_completed"
  | "sandbox.delete_failed"
  // #640 — changes to who can do what inside OpenWind's own tables (user roles
  // themselves live in Zitadel and are out of scope). access.* is the
  // per-ticket __accessUsers ACL (ADR-006/021); workflow.admins_updated is
  // workflows.assigned_to; workflow.transition_roles_updated is a
  // workflow_transitions.allowed_roles change. Migration
  // 0140_admin_audit_log_access_actions.sql extends the DB CHECK constraint in
  // the same commit.
  | "access.granted"
  | "access.updated"
  | "access.revoked"
  | "workflow.admins_updated"
  | "workflow.transition_roles_updated"
  // Segregation of duties: a change to a transition's `conditions`, which holds the
  // actor rules. Migration 0145_admin_audit_log_transition_conditions_action.sql extends
  // the DB CHECK constraint in the same commit.
  | "workflow.transition_conditions_updated"
  // Guarded state override (docs/specs/state-override.md): a record moved to a chosen step by an
  // admin with a recorded reason, and a change to a workflow's override switch. Migration
  // 0146_workflows_state_override.sql extends the DB CHECK constraint in the same commit.
  | "workflow.state_overridden"
  | "workflow.override_policy_updated"
  // #728 — the outcome of erasing a user's, or a purged tenant's, data from Superset (its metadata
  // database and cache). Written by the superset-erasure worker as the system, with the same
  // tenantId, resourceType and resourceId as the platform's own "deleted" or "purge.completed"
  // row, so one search shows who asked and when Superset was cleaned. Migration
  // 0156_superset_erasure_audit_actions.sql extends the DB CHECK constraint in the same commit.
  | "superset_erasure.completed"
  | "superset_erasure.failed"
  // 0168: written once when an erasure is still open 30 days after the row that owed it (#1195).
  | "superset_erasure.breached"
  // 0172: written once per request the sweep closes because Superset reports Stage 2 off (#1217).
  | "superset_erasure.not_owed"
  // #1248, ADR-028 Decision 3 — edits to a workflow's or entity type's definition (states,
  // transitions, SLA hours, entity fields), so "which rules were in force on date X" is answerable
  // without versioning definitions. One entry per request, with the old and new definition values
  // and never record data. Migration 0175 extends the DB CHECK constraint in the same commit.
  | "workflow.state_added"
  | "workflow.state_updated"
  | "workflow.state_removed"
  | "workflow.sla_hours_updated"
  | "workflow.transition_added"
  | "workflow.transition_removed"
  // Integration contract R17: `servicePermitted` set or cleared on an existing transition.
  // Migration 0191 extends the DB CHECK constraint in the same commit.
  | "workflow.transition_service_permitted_updated"
  // Integration contract Phase 1 (T4/T5, migration 0198): copied_fields edits, source updates,
  // and admin source_revision resets.
  | "workflow.copied_fields_updated"
  | "source.updated"
  | "source.revision_reset"
  | "entity_field.added"
  | "entity_field.updated"
  | "entity_field.removed"
  // #1474, ADR-022 Amendment 2 — solution pack applied to a real tenant. Migration 0186 extends
  // the DB CHECK constraint in the same commit.
  | "pack.applied"
  // #1540, ADR-022 Amendment 2 — pack-managed schedule_rules reassigned to a new active tenant
  // admin. Migration 0198 extends the DB CHECK constraint in the same commit.
  | "pack.owner_reassigned"
  // #1599, contract T21 — outbound personal-data register version written or retired.
  // Migration 0198 extends the DB CHECK constraint in the same commit.
  | "data_register.entry_written"
  | "data_register.entry_retired"
  // #1606, contract T10 — admin resolved an unmatched person row.
  // Migration 0200 extends the DB CHECK constraint in the same commit.
  | "unmatched_person.resolved"
  // #1592, transition-outcomes — outcome set, changed, or cleared on a transition.
  // Migration 0196 extends the DB CHECK constraint in the same commit.
  | "workflow.transition_outcome_updated"
  // #1237 — event subscriptions lifecycle. Migration 0200 extends the DB CHECK constraint.
  | "event_subscription.created"
  | "event_subscription.updated"
  | "event_subscription.approved"
  | "event_subscription.disabled"
  | "event_subscription.enabled"
  | "event_subscription.secret_rotated"
  | "event_subscription.deleted"
  | "event_subscription.tested";

export type AuditEntryInput = {
  tenantId: string;
  actorId: string;
  actorType: AuditActorType;
  /** ADR-012 Phase B spec R9/GAP-05 — the real person acting through a third-party API key (actorId/actorType above), distinct identity so search-by-person and search-by-key both work independently. Omit for every non-third-party actor. */
  actingPersonId?: string | undefined;
  resourceType: string;
  resourceId: string;
  action: AuditAction;
  /** Raw field values before mutation — will be redacted for pii/financial fields */
  beforeSnapshot?: Record<string, unknown> | null | undefined;
  /** Raw field values after mutation — will be redacted for pii/financial fields */
  afterSnapshot?: Record<string, unknown> | null | undefined;
  /** Additional context (e.g. transition name, bulk batch id) */
  metadata?: Record<string, unknown> | null | undefined;
  /**
   * Field definitions for the mutated entity type.
   * Used to build the sensitivity map for redaction.
   * If omitted, no redaction is applied (safe fallback for non-entity audits).
   */
  entityFields?: ReadonlyArray<{
    name: string;
    sensitivity: FieldSensitivity;
  }>;
};

/**
 * Write an audit entry in the same transaction as the mutation it describes.
 *
 * Redacts pii/financial field values from before_snapshot and after_snapshot
 * before persisting. Field names are always retained.
 */
export async function writeAuditEntry(
  db: DbOrTx,
  input: AuditEntryInput,
): Promise<void> {
  const sensitivityMap = input.entityFields
    ? buildSensitivityMap(input.entityFields)
    : new Map<string, FieldSensitivity>();

  const beforeSnapshot =
    input.beforeSnapshot !== null && input.beforeSnapshot !== undefined
      ? redactMetadata(input.beforeSnapshot, sensitivityMap)
      : null;

  const afterSnapshot =
    input.afterSnapshot !== null && input.afterSnapshot !== undefined
      ? redactMetadata(input.afterSnapshot, sensitivityMap)
      : null;

  await db.insert(adminAuditLog).values({
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: input.actorType,
    actingPersonId: input.actingPersonId ?? null,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    action: input.action,
    beforeSnapshot: beforeSnapshot,
    afterSnapshot: afterSnapshot,
    metadata: input.metadata ?? null,
  });

  logger.info(
    {
      tenantId: input.tenantId,
      actorId: input.actorId,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      action: input.action,
    },
    "audit: entry written",
  );
}

// ── Query ─────────────────────────────────────────────────────────────────────

export type AuditLogEntry = {
  id: string;
  tenantId: string;
  actorId: string;
  actorType: AuditActorType;
  actingPersonId: string | null;
  resourceType: string;
  resourceId: string;
  action: AuditAction;
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
};

export type QueryAuditLogInput = {
  tenantId: string;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  /** Admin-UI API Keys card view — an "application" can span multiple key
   * rows (rotations), so its access-log filter needs to match any one of
   * several actorIds, not just a single exact key. */
  actorId?: string | string[] | undefined;
  /**
   * Rows written by any of these API keys: actor_id is one of them (a person-backed
   * key), or metadata.apiKeyId is (a service key, whose actor_id is the service,
   * #1473). Unlike a `service:<id>` actorId, it does not match the service's other keys.
   */
  actorOrApiKeyId?: readonly string[] | undefined;
  actorType?: AuditActorType | AuditActorType[] | undefined;
  /** ADR-012 Phase F — the real person acting through a third-party API key, distinct from actorId (the key itself). */
  actingPersonId?: string | undefined;
  /** ADR-012 Phase F — outcome is derived (see classifyOutcome), not stored; this filters by the set of AuditAction values that classify to the given outcome. */
  outcome?: AuditOutcome | undefined;
  /** Phase F follow-up — read vs write is derived (see classifyRequestKind), not stored; this filters by the set of AuditAction values that classify to the given kind. */
  requestKind?: AuditRequestKind | undefined;
  /**
   * Only entries whose action is this one, or any of these. Combined with every
   * other filter by AND, so `outcome` and `action` together return the actions in
   * both sets. An empty array matches nothing.
   */
  action?: AuditAction | readonly AuditAction[] | undefined;
  /** Filter entries created at or after this timestamp */
  from?: Date | undefined;
  /** Filter entries created at or before this timestamp */
  to?: Date | undefined;
  limit?: number | undefined;
  /**
   * Cursor-based pagination — pass the `id` of the last entry returned by the
   * previous page.  Results strictly after (createdAt less than) the cursor
   * entry are returned.
   */
  cursor?: string | undefined;
};

export type QueryAuditLogResult = {
  entries: AuditLogEntry[];
  nextCursor: string | null;
};

/**
 * Query the audit log for a tenant. Always scoped to tenantId via explicit
 * WHERE clause (layer-1 isolation). Caller must also ensure the db/tx is
 * operating under the correct tenant context.
 *
 * Supports filtering by actorId, actorType, resourceType, resourceId,
 * date range (from/to), and cursor-based pagination (cursor = last row id).
 */
export async function queryAuditLog(
  db: DbOrTx,
  input: QueryAuditLogInput,
): Promise<QueryAuditLogResult> {
  const limit = input.limit ?? 50;

  const actions =
    input.action === undefined
      ? undefined
      : typeof input.action === "string"
        ? [input.action]
        : input.action;
  if (actions?.length === 0) {
    return { entries: [], nextCursor: null };
  }

  // Build WHERE conditions
  type Condition = ReturnType<typeof eq>;
  const conditions: Condition[] = [eq(adminAuditLog.tenantId, input.tenantId)];

  if (input.actorId !== undefined) {
    conditions.push(
      Array.isArray(input.actorId)
        ? inArray(adminAuditLog.actorId, input.actorId)
        : eq(adminAuditLog.actorId, input.actorId),
    );
  }
  if (input.actorOrApiKeyId !== undefined) {
    if (input.actorOrApiKeyId.length === 0) {
      return { entries: [], nextCursor: null };
    }
    const ids = [...input.actorOrApiKeyId];
    const byKey = or(
      inArray(adminAuditLog.actorId, ids),
      inArray(sql`${adminAuditLog.metadata} ->> 'apiKeyId'`, ids),
    );
    if (byKey !== undefined) conditions.push(byKey);
  }
  if (input.actorType !== undefined) {
    conditions.push(
      Array.isArray(input.actorType)
        ? inArray(adminAuditLog.actorType, input.actorType)
        : eq(adminAuditLog.actorType, input.actorType),
    );
  }
  if (input.resourceType !== undefined)
    conditions.push(eq(adminAuditLog.resourceType, input.resourceType));
  if (input.resourceId !== undefined)
    conditions.push(eq(adminAuditLog.resourceId, input.resourceId));
  if (input.actingPersonId !== undefined)
    conditions.push(eq(adminAuditLog.actingPersonId, input.actingPersonId));
  if (input.outcome !== undefined)
    conditions.push(
      inArray(adminAuditLog.action, actionsForOutcome(input.outcome)),
    );
  if (input.requestKind !== undefined)
    conditions.push(
      inArray(adminAuditLog.action, actionsForRequestKind(input.requestKind)),
    );
  if (actions !== undefined) {
    conditions.push(
      actions.length === 1
        ? eq(adminAuditLog.action, actions[0] as AuditAction)
        : inArray(adminAuditLog.action, [...actions]),
    );
  }
  if (input.from !== undefined)
    conditions.push(gte(adminAuditLog.createdAt, input.from));
  if (input.to !== undefined)
    conditions.push(lte(adminAuditLog.createdAt, input.to));

  // Keyset pagination on the total order (created_at, id): created_at alone
  // ties for rows written in one transaction (now() is the txn start time).
  // The cursor timestamp round-trips as text: a JS Date truncates the column's
  // microseconds, which would skip rows that differ only below a millisecond.
  if (input.cursor !== undefined) {
    const [cursorRow] = await db
      .select({ createdAt: sql<string>`${adminAuditLog.createdAt}::text` })
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.id, input.cursor),
          eq(adminAuditLog.tenantId, input.tenantId),
        ),
      )
      .limit(1);

    if (cursorRow !== undefined) {
      const cursorAt = sql`${cursorRow.createdAt}::timestamptz`;
      const afterCursor = or(
        sql`${adminAuditLog.createdAt} < ${cursorAt}`,
        and(
          sql`${adminAuditLog.createdAt} = ${cursorAt}`,
          lt(adminAuditLog.id, input.cursor),
        ),
      );
      if (afterCursor !== undefined) conditions.push(afterCursor);
    }
  }

  const rows = await db
    .select()
    .from(adminAuditLog)
    .where(and(...(conditions as [Condition, ...Condition[]])))
    .orderBy(desc(adminAuditLog.createdAt), desc(adminAuditLog.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const entries = (hasMore ? rows.slice(0, limit) : rows).map((r) => ({
    id: r.id,
    tenantId: r.tenantId,
    actorId: r.actorId,
    actorType: r.actorType as AuditActorType,
    actingPersonId: r.actingPersonId,
    resourceType: r.resourceType,
    resourceId: r.resourceId,
    action: r.action as AuditAction,
    beforeSnapshot: r.beforeSnapshot as Record<string, unknown> | null,
    afterSnapshot: r.afterSnapshot as Record<string, unknown> | null,
    metadata: r.metadata as Record<string, unknown> | null,
    createdAt: r.createdAt,
  }));

  const nextCursor =
    hasMore && entries.length > 0
      ? (entries[entries.length - 1]?.id ?? null)
      : null;

  return { entries, nextCursor };
}

/** Placeholder written over person-identifying fields on purge (spec R9).
 *  Uses the same "[REDACTED]" sentinel as PII field redaction (migration 0009)
 *  so dashboards and analytics queries need only one exclusion pattern. */
const PURGED_PERSON_PLACEHOLDER = "[REDACTED]";

/**
 * ADR-012 Phase G, spec R9 -- a tenant purge immediately anonymizes (never
 * deletes) that tenant's admin_audit_log rows: person-identifying fields
 * are replaced with a fixed placeholder, while action/resourceType/
 * resourceId/createdAt (and therefore the derived outcome) are preserved
 * and remain queryable. Only `actorId` on actorType='user' rows is a person
 * identifier -- on 'api_key' and 'service' rows actorId is a machine
 * identity (not a person) and is left untouched; actingPersonId
 * is always a real person identifier whenever set (ADR-012 Phase B,
 * GAP-05), regardless of actorType, so it's always anonymized when present.
 *
 * app_user may only INSERT+SELECT admin_audit_log (append-only invariant,
 * migration 0011), so tenant-purge.ts calls this inside withTenantPurgeContext
 * (migration 0144): tenant_purge_role may UPDATE only the person-identifying
 * columns, and app.tenant_id confines RLS to this tenant. A connection with no
 * tenant context (a superuser, as in the isolation tests) also works.
 */
export async function anonymizeAuditLogForTenant(
  db: DbOrTx,
  tenantId: string,
): Promise<void> {
  // Runtime assertion: never run under ANOTHER tenant's RLS context -- RLS would hide this
  // tenant's rows and the purge would "succeed" having anonymized nothing. The purging
  // tenant's own context (withTenantPurgeContext) is the intended path. Any failure of the
  // check itself must abort: failing open would run the UPDATE in exactly that scenario.
  let tenantSetting: string | null;
  try {
    const rlsContext = await db.execute<{ current_setting: string | null }>(
      sql`SELECT current_setting('app.tenant_id', true) as current_setting`,
    );
    tenantSetting = rlsContext[0]?.current_setting ?? null;
  } catch (err) {
    throw new Error(
      `anonymizeAuditLogForTenant: failed to verify RLS context before UPDATE: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (tenantSetting && tenantSetting !== tenantId) {
    throw new Error(
      `anonymizeAuditLogForTenant: cannot execute UPDATE under another tenant's RLS context (tenant: ${tenantSetting})`,
    );
  }

  // JSON columns first: it reads the actor columns to find the people who
  // acted, so it must see them before the pass below rewrites them (#860).
  await scrubAuditLogPersonIdentifiers(db, tenantId);

  const BATCH_SIZE = 1000;

  // ADR-019 Stage 2 criterion 13 (#1139): tenant purge removes or anonymises audit SQL text.
  // Batched like the actor pass below, so one purge never holds row locks on every SQL-bearing
  // row of a large tenant at once (#1190).
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  while (true) {
    const scrubbed = await db.execute(sql`
      UPDATE admin_audit_log
      SET metadata = metadata - 'sql'
      WHERE id IN (
        SELECT id FROM admin_audit_log
        WHERE tenant_id = ${tenantId}::uuid
          AND metadata ? 'sql'
        LIMIT ${BATCH_SIZE}
      )
      RETURNING id
    `);
    if (scrubbed.length < BATCH_SIZE) {
      break;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  while (true) {
    // Select the next batch of un-anonymized row IDs.
    const batch = await db
      .select({ id: adminAuditLog.id })
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.tenantId, tenantId),
          or(
            and(
              eq(adminAuditLog.actorType, "user"),
              ne(adminAuditLog.actorId, PURGED_PERSON_PLACEHOLDER),
            ),
            and(
              isNotNull(adminAuditLog.actingPersonId),
              ne(adminAuditLog.actingPersonId, PURGED_PERSON_PLACEHOLDER),
            ),
          ),
        ),
      )
      .limit(BATCH_SIZE);

    if (batch.length === 0) {
      break;
    }

    const ids = batch.map((row) => row.id);

    await db
      .update(adminAuditLog)
      .set({
        actorId: sql`CASE WHEN ${adminAuditLog.actorType} = 'user' THEN ${PURGED_PERSON_PLACEHOLDER} ELSE ${adminAuditLog.actorId} END`,
        actingPersonId: sql`CASE WHEN ${adminAuditLog.actingPersonId} IS NOT NULL THEN ${PURGED_PERSON_PLACEHOLDER} ELSE NULL END`,
      })
      .where(inArray(adminAuditLog.id, ids));
  }
}
