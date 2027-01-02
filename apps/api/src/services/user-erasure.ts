import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  lockTenantPackWrites,
  type DbOrTx,
  entityFields,
  tenantUsers,
  savedViews,
  notificationRecipients,
  ticketAlerts,
  accessRequests,
  apiKeys,
  registeredServices,
  entityInstances,
  entityInstanceTags,
  workflows,
  workflowEvents,
  workflowTransitions,
  attachments,
  files,
  idempotencyKeys,
  connectorCredentials,
  tenantMessagingCredentials,
  labels,
  ticketLabels,
  notificationPolicies,
  teams,
  teamMembers,
  services,
  onCallSchedules,
  onCallRotations,
  onCallScheduleNotices,
  scheduleRules,
  tenantPackVersions,
  orgEmployees,
  orgDirectorySyncRuns,
  outboundDataRegisterEntries,
  unmatchedPeople,
  eventSubscriptions,
  eventSubscriptionDeliveries,
  withTenantPurgeRoleSavepoint,
} from "@platform/db";
import type { EntityField } from "@platform/entity-engine";
import { compactTeamPositions } from "@platform/teams";
import { removeWhatsAppUserEntries } from "@platform/notifications";
import { logger } from "@platform/logger";
import { eraseFromScheduleTemplates } from "./erase-template-assignee.js";

const REDACTED = "[REDACTED]";

/**
 * Every user-reference column (`table.column`) that eraseUserFromTenant scrubs.
 * The erasure coverage guard fails if a tenant table gains a user-reference
 * column that is neither listed here nor in USER_REFERENCE_COLUMNS_EXEMPT.
 */
export const USER_REFERENCE_COLUMNS_HANDLED: readonly string[] = [
  "saved_views.user_id",
  "notification_recipients.user_id",
  "ticket_alerts.created_by",
  "ticket_alerts.recipients_snapshot",
  "access_requests.requester_id",
  "access_requests.resolved_by",
  "api_keys.created_by",
  "api_keys.revoked_by",
  "registered_services.created_by",
  "entity_instances.created_by",
  "entity_instances.assigned_to",
  "entity_instances.origin_performer_user_id",
  "entity_instance_tags.created_by",
  "workflows.created_by",
  "workflows.assigned_to",
  "workflow_events.actor_id",
  "workflow_events.origin_performer_user_id",
  "attachments.uploaded_by",
  "attachments.acting_person_id",
  "files.uploaded_by",
  "tenant_users.user_id",
  "idempotency_keys.acting_person_id",
  "connector_credentials.disabled_by",
  "tenant_messaging_credentials.updated_by",
  "labels.created_by",
  "ticket_labels.assigned_by",
  "notification_policies.created_by",
  "teams.created_by",
  "team_members.user_id",
  "services.created_by",
  "on_call_schedules.primary_user_id",
  "on_call_schedules.backup_user_id",
  "on_call_schedules.escalation_manager_user_id",
  "on_call_schedules.created_by",
  "on_call_rotations.last_primary_user_id",
  "on_call_rotations.last_backup_user_id",
  "on_call_rotations.escalation_manager_user_id",
  "on_call_rotations.created_by",
  "on_call_schedule_notices.user_id",
  "schedule_rules.created_by",
  "org_employees.user_id",
  "org_directory_sync_runs.triggered_by",
  "outbound_data_register_entries.created_by",
  // retired_by does not match USER_REFERENCE_PATTERN; listed here by hand (spec R8).
  "outbound_data_register_entries.retired_by",
  "unmatched_people.resolved_user_id",
  "unmatched_people.resolved_by",
  "tenant_pack_versions.applied_by",
  "workflow_transitions.service_permitted_cleared_by",
  "event_subscriptions.created_by",
  "event_subscriptions.approved_by",
  "event_subscriptions.status_changed_by",
  "event_subscription_deliveries.subject_user_ids",
];

/** User-reference columns deliberately left untouched, with the reason. */
export const USER_REFERENCE_COLUMNS_EXEMPT: Readonly<Record<string, string>> = {
  "workflow_events.triggered_by":
    "not a user reference: holds the trigger type ('user', 'automation', 'api', 'system') — matched by the guard's column-name pattern only; the author is workflow_events.actor_id",
  "admin_audit_log.actor_id":
    "append-only security audit trail, kept under Art. 17(3)(b); reporting.* rows are pseudonymised on user erase (ADR-019 criterion 12, #1139); anonymized only on tenant purge",
  "admin_audit_log.acting_person_id":
    "append-only security audit trail, kept under Art. 17(3)(b); reporting.* rows are pseudonymised on user erase (ADR-019 criterion 12, #1139); anonymized only on tenant purge",
  "sandbox_provisioning_jobs.requested_by":
    "platform_admin who requested provisioning, not a tenant member -- table is platform-level (no tenant_id column by design, migration 0137) and is never purged/erased per-tenant",
};

/**
 * Pseudonymous actor identifier for reporting.* audit rows (ADR-019 criterion 12, #1139).
 * Random per erase, never derived from the user id: the id stays on the user's other audit
 * rows, so any function of it would let those rows re-identify the pseudonymised ones.
 * All of the erased user's reporting rows in one tenant share the token, which keeps them
 * correlatable with each other; it does not link across tenants.
 */
export function newReportingPseudonym(): string {
  return `pseudonym:${randomBytes(16).toString("hex")}`;
}

export async function pseudonymiseReportingAuditActor(
  tx: DbOrTx,
  tenantId: string,
  targetUserId: string,
): Promise<number> {
  const pseudonym = newReportingPseudonym();
  return withTenantPurgeRoleSavepoint(tx, async (sp) => {
    const res = await sp.execute<{ count: number }>(sql`
      WITH updated AS (
        UPDATE admin_audit_log
        SET actor_id = CASE
              WHEN actor_id = ${targetUserId} THEN ${pseudonym}
              ELSE actor_id
            END,
            acting_person_id = CASE
              WHEN acting_person_id = ${targetUserId} THEN ${pseudonym}
              ELSE acting_person_id
            END
        WHERE tenant_id = ${tenantId}::uuid
          AND (actor_id = ${targetUserId} OR acting_person_id = ${targetUserId})
          AND action LIKE 'reporting.%'
        RETURNING 1
      )
      SELECT count(*)::int AS count FROM updated
    `);
    return res[0]?.count ?? 0;
  });
}

/**
 * GDPR Art. 17 per-user erasure within one tenant (docs/specs/gdpr-erasure-coverage.md).
 * Must run inside withTenantContext for `tenantId`. Deletes rows that are wholly
 * the user's; redacts or nulls the reference where the row belongs to someone
 * or something else. Every statement also filters on tenant_id explicitly.
 */
/** Days an erased user's API keys keep working before they expire (#688). */
export const API_KEY_ROTATION_GRACE_DAYS = 30;

export type UserErasureResult = {
  /** Keys the target created, now on a forced rotation window. */
  rotatedApiKeys: Array<{ id: string; expiresAt: Date | null }>;
  /**
   * Registered services whose contact_email was the target's own address,
   * now redacted (G-1, #1473). The caller audits each so an admin sets a new contact.
   */
  redactedServiceContacts: Array<{ id: string }>;
  /**
   * API keys (revoked and expired ones included) whose application_contact_email was the
   * target's own address, now redacted (#1561). The caller audits each so an admin sets a new contact.
   */
  redactedPartnerContacts: Array<{ id: string }>;
  /**
   * Whether the target was a member of this tenant (had a tenant_users row) before the erasure.
   * The route erases their Superset account only then (#728), so an admin cannot reach a person
   * outside their organisation through Superset.
   */
  wasMember: boolean;
  /**
   * `reporting.*` audit rows whose actor was replaced by a pseudonym (ADR-019 criterion 12,
   * #1139). Recorded on the erase audit row as evidence for criterion 21.
   */
  reportingAuditRowsPseudonymised: number;
  /**
   * The WhatsApp number the user had agreed to (ADR-025 Decision 5), now
   * removed from the tenant config with their consent and summary entries. The
   * caller opts it out at NMS once the erasure has committed; null if none.
   */
  whatsappPhone: string | null;
};

export async function eraseUserFromTenant(
  tx: DbOrTx,
  tenantId: string,
  targetUserId: string,
): Promise<UserErasureResult> {
  // Before the first write: a pack apply or owner reassignment takes its pack lock first and then
  // writes, so an erasure taking it after its own writes can deadlock with them (#1722, #1729).
  await lockTenantPackWrites(tx, tenantId);

  // Read before tenant_users is deleted below: the text rewrite needs them.
  const [member] = await tx
    .select({ displayName: tenantUsers.displayName, email: tenantUsers.email })
    .from(tenantUsers)
    .where(
      and(
        eq(tenantUsers.tenantId, tenantId),
        eq(tenantUsers.userId, targetUserId),
      ),
    )
    .limit(1);
  await scrubComments(tx, tenantId, targetUserId, {
    displayName: member?.displayName ?? null,
    email: member?.email ?? null,
  });
  await scrubUserRefFields(tx, tenantId, targetUserId);
  const reportingAuditRowsPseudonymised = await pseudonymiseReportingAuditActor(
    tx,
    tenantId,
    targetUserId,
  );

  // saved_views RLS also requires user_id = app.user_id, and the caller is the
  // admin, not the target — switch the GUC to the target for this one delete
  // (transaction-local), then restore it. The savepoint (nested transaction)
  // makes the restore structural: if the delete throws, ROLLBACK TO SAVEPOINT
  // also reverts the GUC, so a caller that catches and carries on in the same
  // transaction never keeps the target's user id as app.user_id.
  // The restore passes NULL when app.user_id was unset, meaning "back to
  // nothing". Postgres still *reads* an unregistered custom GUC back as ''
  // after any set_config in the session — so do pooled connections generally —
  // which is why policies reading app.user_id must use
  // NULLIF(current_setting(...), '') before any cast (db-conventions.md).
  await tx.transaction(async (sp) => {
    const [setting] = await sp.execute<{ current: string | null }>(
      sql`SELECT current_setting('app.user_id', true) AS current`,
    );
    await sp.execute(
      sql`SELECT set_config('app.user_id', ${targetUserId}, true)`,
    );
    await sp
      .delete(savedViews)
      .where(
        and(
          eq(savedViews.tenantId, tenantId),
          eq(savedViews.userId, targetUserId),
        ),
      );
    await sp.execute(
      sql`SELECT set_config('app.user_id', ${setting?.current ?? null}, true)`,
    );
  });

  await tx
    .delete(notificationRecipients)
    .where(
      and(
        eq(notificationRecipients.tenantId, tenantId),
        eq(notificationRecipients.userId, targetUserId),
      ),
    );

  await tx
    .delete(ticketAlerts)
    .where(
      and(
        eq(ticketAlerts.tenantId, tenantId),
        eq(ticketAlerts.createdBy, targetUserId),
      ),
    );
  // Someone else's alert that snapshotted the target as a recipient
  await tx
    .update(ticketAlerts)
    .set({
      recipientsSnapshot: sql`${ticketAlerts.recipientsSnapshot} - ${targetUserId}::text`,
    })
    .where(
      and(
        eq(ticketAlerts.tenantId, tenantId),
        sql`${ticketAlerts.recipientsSnapshot} ? ${targetUserId}::text`,
      ),
    );

  // #688: a pending request from an erased user is dead and goes; a resolved
  // one is access-grant history and stays, anonymized.
  await tx
    .delete(accessRequests)
    .where(
      and(
        eq(accessRequests.tenantId, tenantId),
        eq(accessRequests.requesterId, targetUserId),
        eq(accessRequests.status, "pending"),
      ),
    );
  await tx
    .update(accessRequests)
    .set({ requesterId: REDACTED })
    .where(
      and(
        eq(accessRequests.tenantId, tenantId),
        eq(accessRequests.requesterId, targetUserId),
        // status is CHECK-constrained to pending/approved/rejected, so this
        // plus the pending delete above covers every row.
        ne(accessRequests.status, "pending"),
      ),
    );
  await tx
    .update(accessRequests)
    .set({ resolvedBy: REDACTED })
    .where(
      and(
        eq(accessRequests.tenantId, tenantId),
        eq(accessRequests.resolvedBy, targetUserId),
      ),
    );

  // #688: keys are org-owned integration credentials (scopes live on the key,
  // not the creator), so they survive — deleting them broke live
  // integrations. But the erased person may still hold the secret, so each
  // key gets a forced rotation window: expires_at is pulled in to at most
  // API_KEY_ROTATION_GRACE_DAYS from now (ADR-008 expiry, enforced at auth),
  // and the caller audits each key so admins can find what to rotate.
  const rotateBy = new Date(
    Date.now() + API_KEY_ROTATION_GRACE_DAYS * 24 * 60 * 60 * 1000,
  );
  const rotatedApiKeys = await tx
    .update(apiKeys)
    .set({
      createdBy: REDACTED,
      expiresAt: sql`LEAST(COALESCE(${apiKeys.expiresAt}, ${rotateBy.toISOString()}::timestamptz), ${rotateBy.toISOString()}::timestamptz)`,
    })
    .where(
      and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.createdBy, targetUserId)),
    )
    .returning({ id: apiKeys.id, expiresAt: apiKeys.expiresAt });
  await tx
    .update(apiKeys)
    .set({ revokedBy: REDACTED })
    .where(
      and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.revokedBy, targetUserId)),
    );
  // Bookkeeping only (who registered the machine/service caller, #1473);
  // nulled, the row itself belongs to the organisation.
  await tx
    .update(registeredServices)
    .set({ createdBy: null })
    .where(
      and(
        eq(registeredServices.tenantId, tenantId),
        eq(registeredServices.createdBy, targetUserId),
      ),
    );
  // G-1 (#1473): contact_email should be a role mailbox, but nothing enforces
  // it, so a contact equal to the erased member's address is redacted (the
  // column is NOT NULL) and returned for the caller to audit, so an admin sets
  // a new contact. Only a member's address is known here.
  const memberEmail = member?.email?.trim() ?? "";
  if (member !== undefined && memberEmail === "") {
    logger.debug(
      { tenantId },
      "Erased member has no email on record; service and partner contacts not checked",
    );
  }
  const redactedServiceContacts =
    memberEmail === ""
      ? []
      : await tx
          .update(registeredServices)
          .set({ contactEmail: REDACTED })
          .where(
            and(
              eq(registeredServices.tenantId, tenantId),
              sql`lower(btrim(${registeredServices.contactEmail})) = lower(${memberEmail}::text)`,
            ),
          )
          .returning({ id: registeredServices.id });
  // #1561: the same gap for a partner key's application_contact_email. Every key of the tenant,
  // revoked and expired ones too, because rotation copies the column forward.
  const redactedPartnerContacts =
    memberEmail === ""
      ? []
      : await tx
          .update(apiKeys)
          .set({ applicationContactEmail: REDACTED })
          .where(
            and(
              eq(apiKeys.tenantId, tenantId),
              sql`lower(btrim(${apiKeys.applicationContactEmail})) = lower(${memberEmail}::text)`,
            ),
          )
          .returning({ id: apiKeys.id });

  await tx
    .update(entityInstances)
    .set({ createdBy: null })
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        eq(entityInstances.createdBy, targetUserId),
      ),
    );
  await tx
    .update(entityInstances)
    .set({ assignedTo: null })
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        eq(entityInstances.assignedTo, targetUserId),
      ),
    );
  // origin_* is all-or-nothing (CHECK entity_instances_origin_all_or_nothing),
  // so the performer is redacted rather than nulled.
  await tx
    .update(entityInstances)
    .set({ originPerformerUserId: REDACTED })
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        eq(entityInstances.originPerformerUserId, targetUserId),
      ),
    );
  // Per-record access grants live in the fields payload in two shapes: the
  // current {userId: {level, tag}} map and a legacy string[] still read by
  // entity-access.ts. `#-` with a text path element throws on an array, so
  // branch on the shape.
  await tx
    .update(entityInstances)
    .set({
      fields: sql`CASE jsonb_typeof(${entityInstances.fields} -> '__accessUsers')
        WHEN 'array' THEN jsonb_set(${entityInstances.fields}, '{__accessUsers}', (${entityInstances.fields} -> '__accessUsers') - ${targetUserId}::text)
        ELSE ${entityInstances.fields} #- ARRAY['__accessUsers', ${targetUserId}::text]
      END`,
    })
    .where(
      and(
        eq(entityInstances.tenantId, tenantId),
        sql`${entityInstances.fields} -> '__accessUsers' ? ${targetUserId}::text`,
      ),
    );

  await tx
    .update(entityInstanceTags)
    .set({ createdBy: REDACTED })
    .where(
      and(
        eq(entityInstanceTags.tenantId, tenantId),
        eq(entityInstanceTags.createdBy, targetUserId),
      ),
    );

  await tx
    .update(workflows)
    .set({ createdBy: null })
    .where(
      and(
        eq(workflows.tenantId, tenantId),
        eq(workflows.createdBy, targetUserId),
      ),
    );
  await tx
    .update(workflows)
    .set({
      assignedTo: sql`array_remove(${workflows.assignedTo}, ${targetUserId})`,
    })
    .where(
      and(
        eq(workflows.tenantId, tenantId),
        sql`${targetUserId} = ANY(${workflows.assignedTo})`,
      ),
    );

  // Third-party writes record the acting person in metadata too, and the
  // actor may be the API key rather than the person, so match it directly.
  await tx
    .update(workflowEvents)
    .set({
      metadata: sql`jsonb_set(${workflowEvents.metadata}, '{actingPersonId}', to_jsonb(${REDACTED}::text))`,
    })
    .where(
      and(
        eq(workflowEvents.tenantId, tenantId),
        sql`jsonb_typeof(${workflowEvents.metadata}) = 'object'`,
        sql`${workflowEvents.metadata} ->> 'actingPersonId' = ${targetUserId}`,
      ),
    );
  // Third-party source-updates record performedByUserId / performedByName /
  // performedByEmail in metadata (comment itself holds no personal data).
  await tx
    .update(workflowEvents)
    .set({
      metadata: sql`${workflowEvents.metadata}
        || jsonb_build_object('performedByUserId', to_jsonb(${REDACTED}::text))
        || CASE WHEN ${workflowEvents.metadata} ? 'performedByName'
          THEN jsonb_build_object('performedByName', to_jsonb(${REDACTED}::text))
          ELSE '{}'::jsonb END
        || CASE WHEN ${workflowEvents.metadata} ? 'performedByEmail'
          THEN jsonb_build_object('performedByEmail', to_jsonb(${REDACTED}::text))
          ELSE '{}'::jsonb END`,
    })
    .where(
      and(
        eq(workflowEvents.tenantId, tenantId),
        sql`jsonb_typeof(${workflowEvents.metadata}) = 'object'`,
        sql`${workflowEvents.metadata} ->> 'performedByUserId' = ${targetUserId}`,
      ),
    );
  // Field-change history: metadata.changed.<field> = {old, new}
  await tx
    .update(workflowEvents)
    .set({
      metadata: sql`jsonb_set(${workflowEvents.metadata}, '{changed}', COALESCE((
        SELECT jsonb_object_agg(k, CASE WHEN jsonb_typeof(v) = 'object' THEN v
          || CASE WHEN v ->> 'old' = ${targetUserId} THEN jsonb_build_object('old', ${REDACTED}::text) ELSE '{}'::jsonb END
          || CASE WHEN v ->> 'new' = ${targetUserId} THEN jsonb_build_object('new', ${REDACTED}::text) ELSE '{}'::jsonb END
          ELSE v END)
        FROM jsonb_each(${workflowEvents.metadata} -> 'changed') AS e(k, v)), '{}'::jsonb))`,
    })
    .where(
      and(
        eq(workflowEvents.tenantId, tenantId),
        sql`jsonb_typeof(${workflowEvents.metadata} -> 'changed') = 'object'`,
        sql`EXISTS (SELECT 1 FROM jsonb_each(${workflowEvents.metadata} -> 'changed') AS e(k, v)
          WHERE jsonb_typeof(v) = 'object' AND (v ->> 'old' = ${targetUserId} OR v ->> 'new' = ${targetUserId}))`,
      ),
    );

  // The event's actorName is a display-name snapshot of the same person. Match on
  // actor_id: triggered_by holds the trigger type ('user', 'automation', 'api',
  // 'system'), never a user id, so it is left untouched (and exempt above).
  await tx
    .update(workflowEvents)
    .set({
      actorId: REDACTED,
      metadata: sql`CASE WHEN ${workflowEvents.metadata} ? 'actorName'
        THEN jsonb_set(${workflowEvents.metadata}, '{actorName}', to_jsonb(${REDACTED}::text))
        ELSE ${workflowEvents.metadata} END`,
    })
    .where(
      and(
        eq(workflowEvents.tenantId, tenantId),
        eq(workflowEvents.actorId, targetUserId),
      ),
    );
  await tx
    .update(workflowEvents)
    .set({ originPerformerUserId: REDACTED })
    .where(
      and(
        eq(workflowEvents.tenantId, tenantId),
        eq(workflowEvents.originPerformerUserId, targetUserId),
      ),
    );

  await tx
    .update(attachments)
    .set({
      uploadedBy: sql`CASE WHEN ${attachments.uploadedBy} = ${targetUserId} THEN ${REDACTED} ELSE ${attachments.uploadedBy} END`,
      actingPersonId: sql`CASE WHEN ${attachments.actingPersonId} = ${targetUserId} THEN ${REDACTED} ELSE ${attachments.actingPersonId} END`,
    })
    .where(
      and(
        eq(attachments.tenantId, tenantId),
        or(
          eq(attachments.uploadedBy, targetUserId),
          eq(attachments.actingPersonId, targetUserId),
        ),
      ),
    );
  await tx
    .update(files)
    .set({ uploadedBy: REDACTED })
    .where(
      and(eq(files.tenantId, tenantId), eq(files.uploadedBy, targetUserId)),
    );

  await tx
    .update(connectorCredentials)
    .set({ disabledBy: REDACTED })
    .where(
      and(
        eq(connectorCredentials.tenantId, tenantId),
        eq(connectorCredentials.disabledBy, targetUserId),
      ),
    );
  await tx
    .update(workflowTransitions)
    .set({ servicePermittedClearedBy: REDACTED })
    .where(
      and(
        eq(workflowTransitions.tenantId, tenantId),
        eq(workflowTransitions.servicePermittedClearedBy, targetUserId),
      ),
    );
  // Bookkeeping only (who last saved the organisation's WhatsApp provider
  // settings, ADR-025); nulled, the row itself belongs to the organisation.
  await tx
    .update(tenantMessagingCredentials)
    .set({ updatedBy: null })
    .where(
      and(
        eq(tenantMessagingCredentials.tenantId, tenantId),
        eq(tenantMessagingCredentials.updatedBy, targetUserId),
      ),
    );
  await tx
    .update(labels)
    .set({ createdBy: REDACTED })
    .where(
      and(eq(labels.tenantId, tenantId), eq(labels.createdBy, targetUserId)),
    );
  await tx
    .update(ticketLabels)
    .set({ assignedBy: REDACTED })
    .where(
      and(
        eq(ticketLabels.tenantId, tenantId),
        eq(ticketLabels.assignedBy, targetUserId),
      ),
    );
  await tx
    .update(notificationPolicies)
    .set({ createdBy: REDACTED })
    .where(
      and(
        eq(notificationPolicies.tenantId, tenantId),
        eq(notificationPolicies.createdBy, targetUserId),
      ),
    );
  const removedFrom = await tx
    .delete(teamMembers)
    .where(
      and(
        eq(teamMembers.tenantId, tenantId),
        eq(teamMembers.userId, targetUserId),
      ),
    )
    .returning({ teamId: teamMembers.teamId });
  for (const teamId of new Set(removedFrom.map((r) => r.teamId))) {
    await compactTeamPositions(tx, tenantId, teamId);
  }
  await tx
    .update(teams)
    .set({ createdBy: REDACTED })
    .where(
      and(eq(teams.tenantId, tenantId), eq(teams.createdBy, targetUserId)),
    );
  await tx
    .update(services)
    .set({ createdBy: REDACTED })
    .where(
      and(
        eq(services.tenantId, tenantId),
        eq(services.createdBy, targetUserId),
      ),
    );

  // On-call (#688): every shift is kept with the primary redacted. The
  // resolver skips an unresolvable primary and pages backup, then escalation
  // (packages/teams oncall-resolver.ts), so a current or future shift keeps
  // its remaining cover; an ended one is coverage history.
  // primary/backup/escalation user columns are Zitadel `sub` text with no FK to
  // tenant_users (migration 0094), so redacting them here cannot block the
  // tenant_users DELETE at the end of this function.
  await tx
    .update(onCallSchedules)
    .set({ primaryUserId: REDACTED })
    .where(
      and(
        eq(onCallSchedules.tenantId, tenantId),
        eq(onCallSchedules.primaryUserId, targetUserId),
      ),
    );
  await tx
    .update(onCallSchedules)
    .set({ backupUserId: null })
    .where(
      and(
        eq(onCallSchedules.tenantId, tenantId),
        eq(onCallSchedules.backupUserId, targetUserId),
      ),
    );
  await tx
    .update(onCallSchedules)
    .set({ escalationManagerUserId: null })
    .where(
      and(
        eq(onCallSchedules.tenantId, tenantId),
        eq(onCallSchedules.escalationManagerUserId, targetUserId),
      ),
    );
  await tx
    .update(onCallSchedules)
    .set({ createdBy: REDACTED })
    .where(
      and(
        eq(onCallSchedules.tenantId, tenantId),
        eq(onCallSchedules.createdBy, targetUserId),
      ),
    );
  // Rotation cursors (oncall-team-rotation R5): a redacted last primary is "not a member", so the
  // next window starts from the head of the team list; backup and escalation manager are just cleared.
  await tx
    .update(onCallRotations)
    .set({ lastPrimaryUserId: REDACTED })
    .where(
      and(
        eq(onCallRotations.tenantId, tenantId),
        eq(onCallRotations.lastPrimaryUserId, targetUserId),
      ),
    );
  await tx
    .update(onCallRotations)
    .set({ lastBackupUserId: null })
    .where(
      and(
        eq(onCallRotations.tenantId, tenantId),
        eq(onCallRotations.lastBackupUserId, targetUserId),
      ),
    );
  await tx
    .update(onCallRotations)
    .set({ escalationManagerUserId: null })
    .where(
      and(
        eq(onCallRotations.tenantId, tenantId),
        eq(onCallRotations.escalationManagerUserId, targetUserId),
      ),
    );
  await tx
    .update(onCallRotations)
    .set({ createdBy: REDACTED })
    .where(
      and(
        eq(onCallRotations.tenantId, tenantId),
        eq(onCallRotations.createdBy, targetUserId),
      ),
    );
  await tx
    .delete(onCallScheduleNotices)
    .where(
      and(
        eq(onCallScheduleNotices.tenantId, tenantId),
        eq(onCallScheduleNotices.userId, targetUserId),
      ),
    );

  // ADR-017 Decision 5: a rule whose creator is gone logs failed executions
  // until an admin reassigns created_by — the accepted behaviour for an
  // inactive creator, which is what an erased creator is.
  await tx
    .update(scheduleRules)
    .set({ createdBy: REDACTED })
    .where(
      and(
        eq(scheduleRules.tenantId, tenantId),
        eq(scheduleRules.createdBy, targetUserId),
      ),
    );

  await eraseFromScheduleTemplates(tx, tenantId, targetUserId, REDACTED);

  // #1540: who applied a pack is kept as history, without the user id.
  await tx
    .update(tenantPackVersions)
    .set({ appliedBy: REDACTED })
    .where(
      and(
        eq(tenantPackVersions.tenantId, tenantId),
        eq(tenantPackVersions.appliedBy, targetUserId),
      ),
    );

  // Event subscriptions (#1237, R9): pseudonymise user actor columns (service: ids never match targetUserId),
  // and scrub personal data from undelivered/exhausted delivery payloads containing targetUserId.
  await tx
    .update(eventSubscriptions)
    .set({
      createdBy: sql`CASE WHEN ${eventSubscriptions.createdBy} = ${targetUserId} THEN ${REDACTED} ELSE ${eventSubscriptions.createdBy} END`,
      approvedBy: sql`CASE WHEN ${eventSubscriptions.approvedBy} = ${targetUserId} THEN ${REDACTED} ELSE ${eventSubscriptions.approvedBy} END`,
      statusChangedBy: sql`CASE WHEN ${eventSubscriptions.statusChangedBy} = ${targetUserId} THEN ${REDACTED} ELSE ${eventSubscriptions.statusChangedBy} END`,
    })
    .where(
      and(
        eq(eventSubscriptions.tenantId, tenantId),
        or(
          eq(eventSubscriptions.createdBy, targetUserId),
          eq(eventSubscriptions.approvedBy, targetUserId),
          eq(eventSubscriptions.statusChangedBy, targetUserId),
        ),
      ),
    );

  await tx
    .update(eventSubscriptionDeliveries)
    .set({
      data: sql`CASE
        WHEN ${eventSubscriptionDeliveries.data} IS NOT NULL
         AND jsonb_typeof(${eventSubscriptionDeliveries.data} -> 'event' -> 'assignee') = 'object'
        THEN jsonb_set(${eventSubscriptionDeliveries.data}, '{event,assignee,email}', 'null'::jsonb, false)
        WHEN ${eventSubscriptionDeliveries.data} IS NOT NULL
         AND jsonb_typeof(${eventSubscriptionDeliveries.data} -> 'event' -> 'comment') = 'string'
        THEN jsonb_set(${eventSubscriptionDeliveries.data}, '{event,comment}', 'null'::jsonb, false)
        ELSE ${eventSubscriptionDeliveries.data}
      END`,
      subjectUserIds: sql`array_remove(${eventSubscriptionDeliveries.subjectUserIds}, ${targetUserId})`,
    })
    .where(
      and(
        eq(eventSubscriptionDeliveries.tenantId, tenantId),
        inArray(eventSubscriptionDeliveries.status, [
          "held",
          "queued",
          "exhausted",
        ]),
        sql`${targetUserId} = ANY(${eventSubscriptionDeliveries.subjectUserIds})`,
      ),
    );

  // docs/specs/org-directory.md T12 -- reparent this user's direct reports one hop
  // up to their own parent (same mechanic as R5's manager-removal reparent,
  // simpler here since we already have the row's own parent_id on hand, no
  // prior-tree diff needed), then delete the row itself. This table mirrors an
  // external identity's own record, not a tenant-owned resource referencing the
  // user, so "redact the reference" doesn't apply the way it does for the
  // created_by-style columns above -- the whole row IS the erased user.
  const [erasedEmployee] = await tx
    .select({ id: orgEmployees.id, parentId: orgEmployees.parentId })
    .from(orgEmployees)
    .where(
      and(
        eq(orgEmployees.tenantId, tenantId),
        eq(orgEmployees.userId, targetUserId),
      ),
    )
    .limit(1);
  if (erasedEmployee) {
    // R3 fallback: a parentless non-root employee (shouldn't happen post-sync,
    // but nothing in the schema forbids it) reparents its reports to the
    // tenant's root rather than detaching them with a null parent_id.
    let fallbackParentId = erasedEmployee.parentId;
    if (fallbackParentId === null) {
      // No exclusion of erasedEmployee.id needed here: it can never itself be
      // the root, since the root row's userId is always NULL
      // (packages/db/src/schema/org-directory.ts) while erasedEmployee was
      // just selected by a non-null targetUserId above.
      const [root] = await tx
        .select({ id: orgEmployees.id })
        .from(orgEmployees)
        .where(
          and(
            eq(orgEmployees.tenantId, tenantId),
            eq(orgEmployees.isRoot, true),
          ),
        )
        .limit(1);
      // A missing root here means the org tree is already in a corrupt or
      // never-synced state -- silently writing parent_id = NULL onto this
      // employee's direct reports would detach them from the tree entirely
      // (violates the "no orphaned employee" invariant, R3). Surface it as a
      // thrown error instead: the erasure transaction rolls back and the
      // operator has a clear signal to investigate, rather than a
      // silently-corrupted tree discovered later.
      if (!root) {
        throw new Error(
          `org-directory erasure: no root employee found for tenant ${tenantId} -- cannot reparent ${targetUserId}'s reports`,
        );
      }
      fallbackParentId = root.id;
    }
    await tx
      .update(orgEmployees)
      .set({ parentId: fallbackParentId })
      .where(
        and(
          eq(orgEmployees.tenantId, tenantId),
          eq(orgEmployees.parentId, erasedEmployee.id),
        ),
      );
    await tx
      .delete(orgEmployees)
      .where(
        and(
          eq(orgEmployees.tenantId, tenantId),
          eq(orgEmployees.id, erasedEmployee.id),
        ),
      );
  }
  await tx
    .update(orgDirectorySyncRuns)
    .set({ triggeredBy: REDACTED })
    .where(
      and(
        eq(orgDirectorySyncRuns.tenantId, tenantId),
        eq(orgDirectorySyncRuns.triggeredBy, targetUserId),
      ),
    );

  // Outbound personal-data register (#1599, contract T21, spec R8):
  // Redact user-kind actor ids on both active and retired rows; never touch
  // service: actors (ADR-012 S10). Two targeted UPDATEs keep untouched columns
  // clean under the identity/immutability trigger (migration 0193).
  await tx
    .update(outboundDataRegisterEntries)
    .set({ createdBy: REDACTED })
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, tenantId),
        eq(outboundDataRegisterEntries.createdByKind, "user"),
        eq(outboundDataRegisterEntries.createdBy, targetUserId),
      ),
    );
  await tx
    .update(outboundDataRegisterEntries)
    .set({ retiredBy: REDACTED })
    .where(
      and(
        eq(outboundDataRegisterEntries.tenantId, tenantId),
        eq(outboundDataRegisterEntries.retiredByKind, "user"),
        eq(outboundDataRegisterEntries.retiredBy, targetUserId),
      ),
    );

  // Unmatched people (integration contract T10, #1606): before redacting
  // unmatched_people.email, collect emails resolved to this user so we can also
  // redact any earlier workflow_events that recorded performedByEmail when the
  // person was still unmatched.
  const resolvedUnmatchedRows = await tx
    .select({ email: unmatchedPeople.email })
    .from(unmatchedPeople)
    .where(
      and(
        eq(unmatchedPeople.tenantId, tenantId),
        eq(unmatchedPeople.resolvedUserId, targetUserId),
        sql`${unmatchedPeople.email} <> ${REDACTED}`,
      ),
    );
  const resolvedUnmatchedEmails = [
    ...new Set(
      resolvedUnmatchedRows
        .map((r) => r.email.trim().toLowerCase())
        .filter((e) => e.length > 0),
    ),
  ];
  if (resolvedUnmatchedEmails.length > 0) {
    const emailListSql = sql.join(
      resolvedUnmatchedEmails.map((e) => sql`${e}`),
      sql`, `,
    );
    await tx
      .update(workflowEvents)
      .set({
        metadata: sql`${workflowEvents.metadata}
          || jsonb_build_object('performedByEmail', to_jsonb(${REDACTED}::text))
          || CASE WHEN ${workflowEvents.metadata} ? 'performedByName'
            THEN jsonb_build_object('performedByName', to_jsonb(${REDACTED}::text))
            ELSE '{}'::jsonb END`,
      })
      .where(
        and(
          eq(workflowEvents.tenantId, tenantId),
          sql`jsonb_typeof(${workflowEvents.metadata}) = 'object'`,
          sql`lower(${workflowEvents.metadata} ->> 'performedByEmail') IN (${emailListSql})`,
        ),
      );
  }

  await tx
    .update(unmatchedPeople)
    .set({ email: REDACTED, resolvedUserId: REDACTED })
    .where(
      and(
        eq(unmatchedPeople.tenantId, tenantId),
        eq(unmatchedPeople.resolvedUserId, targetUserId),
      ),
    );
  await tx
    .update(unmatchedPeople)
    .set({ resolvedBy: REDACTED })
    .where(
      and(
        eq(unmatchedPeople.tenantId, tenantId),
        eq(unmatchedPeople.resolvedBy, targetUserId),
      ),
    );

  // ADR-025 Decision 5: the user's WhatsApp consent (with the number they
  // agreed to) and summary schedule live in the tenant config, per user. Only
  // those two entries are removed; the rest of config is left alone.
  const whatsappPhone = await removeWhatsAppUserEntries(
    tx,
    tenantId,
    targetUserId,
  );

  // Last: tenant membership (and the acting-person replay cache tied to it)
  // goes only after every footprint of the user in the tenant is scrubbed.
  await tx
    .delete(tenantUsers)
    .where(
      and(
        eq(tenantUsers.tenantId, tenantId),
        eq(tenantUsers.userId, targetUserId),
      ),
    );
  await tx
    .delete(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.tenantId, tenantId),
        eq(idempotencyKeys.actingPersonId, targetUserId),
      ),
    );

  return {
    rotatedApiKeys,
    redactedServiceContacts,
    redactedPartnerContacts,
    wasMember: member !== undefined,
    reportingAuditRowsPseudonymised,
    whatsappPhone,
  };
}

/**
 * Which field types store a user id in entity_instances.fields (#688).
 * Exhaustive over EntityField["fieldType"], so adding a field type fails
 * typecheck until it is classified here.
 */
export const USER_ID_FIELD_TYPES: Readonly<
  Record<EntityField["fieldType"], boolean>
> = {
  text: false,
  longtext: false,
  number: false,
  currency: false,
  date: false,
  datetime: false,
  boolean: false,
  enum: false,
  select: false,
  multi_enum: false,
  user_ref: true,
  entity_ref: false,
  file: false,
  files: false,
  formula: false,
  lookup: false,
  // A table's columns are text, number, currency, date and enum only: a user_ref column is refused
  // when the field is defined (ADR-026 Decision 2), so no user id is ever stored inside a table.
  line_items: false,
};

const USER_ID_FIELD_TYPE_NAMES = Object.entries(USER_ID_FIELD_TYPES)
  .filter(([, holdsUserId]) => holdsUserId)
  .map(([type]) => type);

// Optional user-id fields lose the key; required ones can't be emptied, so
// they are redacted. System-template fields (tenant_id NULL) apply to this
// tenant's instances too. entity_instances.fields is flat by the entity-engine
// contract — every field is a top-level key named by entity_fields.name — so a
// single-element path reaches every user_ref value.
async function scrubUserRefFields(
  tx: DbOrTx,
  tenantId: string,
  targetUserId: string,
): Promise<void> {
  const refFields = await tx
    .select({
      entityTypeId: entityFields.entityTypeId,
      name: entityFields.name,
      isRequired: entityFields.isRequired,
    })
    .from(entityFields)
    .where(
      and(
        inArray(entityFields.fieldType, USER_ID_FIELD_TYPE_NAMES),
        or(eq(entityFields.tenantId, tenantId), isNull(entityFields.tenantId)),
      ),
    );
  for (const field of refFields) {
    await tx
      .update(entityInstances)
      .set({
        fields: field.isRequired
          ? sql`jsonb_set(${entityInstances.fields}, ARRAY[${field.name}::text], to_jsonb(${REDACTED}::text))`
          : sql`${entityInstances.fields} - ${field.name}::text`,
      })
      .where(
        and(
          eq(entityInstances.tenantId, tenantId),
          eq(entityInstances.entityTypeId, field.entityTypeId),
          sql`${entityInstances.fields} ->> ${field.name}::text = ${targetUserId}`,
        ),
      );
  }
}

const escapeRegex = (value: string): string =>
  value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

// Comments are workflow_events with metadata {type, text, mentions[], ...}.
// Two passes:
//   1. Comments that recorded a mention of the target: the id is removed from
//      mentions, and the display name, email and user id in their text are
//      redacted. A same-named person in other comments is left alone (V2).
//   2. Any other comment in the tenant: only the email and user id are
//      redacted. They are unique identifiers, so unlike a display name they
//      can't hit a bystander, and finding them by text means a mention that
//      was never recorded (the resolution job ran late, or never) can't keep
//      them alive (#769).
//   "@<display name>" -> "@[REDACTED]"   (internal comments)
//   email, user id    -> "[REDACTED]"    (third-party comments mention by
//                                         identifier, #689)
const MIN_TEXT_SCAN_ID_LENGTH = 8;

async function scrubComments(
  tx: DbOrTx,
  tenantId: string,
  targetUserId: string,
  identity: { displayName: string | null; email: string | null },
): Promise<void> {
  // Word-boundary match: target "Ann" must not rewrite "@Anne". Very short
  // names and ids are too likely to collide, so they are left in the text
  // (ids are still scrubbed from mentions).
  const name = identity.displayName?.trim() ?? "";
  const email = identity.email?.trim() ?? "";
  const rewrites: Array<{
    kind: "name" | "email" | "id";
    pattern: string;
    replacement: string;
    flags: string;
  }> = [];
  if (name.length >= 3) {
    rewrites.push({
      kind: "name",
      pattern: `@${escapeRegex(name)}(?![[:alnum:]_])`,
      replacement: `@${REDACTED}`,
      flags: "g",
    });
  }
  if (/^[^@\s]+@[^@\s]+$/.test(email)) {
    // Not inside a longer address: "malice@x.com" is not "alice@x.com", and
    // "alice@x.co" is not "alice@x.co.uk" — but a sentence-ending "." after
    // the address must still match.
    rewrites.push({
      kind: "email",
      pattern: `(?<![[:alnum:]._%+-])${escapeRegex(email)}(?![[:alnum:]_-]|\\.[[:alnum:]])`,
      replacement: REDACTED,
      flags: "gi",
    });
  }
  if (targetUserId.length >= 3) {
    // Case-sensitive, unlike the email match: assumes user ids are lowercase
    // (Zitadel's are numeric). Add the "i" flag if that ever stops holding.
    rewrites.push({
      kind: "id",
      pattern: `(?<![[:alnum:]_-])${escapeRegex(targetUserId)}(?![[:alnum:]_-])`,
      replacement: REDACTED,
      flags: "g",
    });
  }

  // Identifiers the commenters typed for the target (login names, other
  // address forms), recorded by the mention-resolution worker (#769). A login
  // name is stored nowhere else in the tenant, so this is the only way to find
  // it in text. Each one is redacted only in the comments that recorded it,
  // before pass 1 drops the entry: a login name is a plain word ("admin"), so
  // it must not be scanned for tenant-wide, nor applied to a comment that
  // merely mentions the target by another identifier.
  const recordedAs = sql`CASE WHEN jsonb_typeof(${workflowEvents.metadata} -> 'mentionIdentifiers' -> ${targetUserId}::text) = 'array'
    THEN ${workflowEvents.metadata} -> 'mentionIdentifiers' -> ${targetUserId}::text
    ELSE '[]'::jsonb END`;
  const recorded = await tx.execute<{ alias: string }>(sql`
    SELECT DISTINCT alias
    FROM workflow_events,
      jsonb_array_elements_text(${recordedAs}) AS alias
    WHERE tenant_id = ${tenantId}
      AND metadata ->> 'type' = 'comment'
  `);
  const known = new Set([email.toLowerCase(), targetUserId]);
  for (const { alias } of recorded) {
    const value = alias.trim();
    if (value.length < 3 || known.has(value.toLowerCase())) continue;
    known.add(value.toLowerCase());
    const pattern = `(?<![[:alnum:]._%+-])${escapeRegex(value)}(?![[:alnum:]_-]|\\.[[:alnum:]])`;
    await tx
      .update(workflowEvents)
      .set({
        metadata: sql`jsonb_set(${workflowEvents.metadata}, '{text}', to_jsonb(regexp_replace(${workflowEvents.metadata} ->> 'text', ${pattern}::text, ${REDACTED}::text, 'gi')))`,
      })
      .where(
        and(
          eq(workflowEvents.tenantId, tenantId),
          sql`${workflowEvents.metadata} ->> 'type' = 'comment'`,
          sql`jsonb_typeof(${workflowEvents.metadata} -> 'text') = 'string'`,
          sql`jsonb_typeof(${workflowEvents.metadata} -> 'mentionIdentifiers' -> ${targetUserId}::text) = 'array'`,
          sql`${workflowEvents.metadata} -> 'mentionIdentifiers' -> ${targetUserId}::text ? ${value}::text`,
        ),
      );
  }

  const rewriteText = (
    subset: typeof rewrites,
    base: ReturnType<typeof sql>,
  ): ReturnType<typeof sql> => {
    let text = sql`${workflowEvents.metadata} ->> 'text'`;
    for (const r of subset) {
      text = sql`regexp_replace(${text}, ${r.pattern}::text, ${r.replacement}::text, ${r.flags}::text)`;
    }
    return sql`CASE WHEN jsonb_typeof(${workflowEvents.metadata} -> 'text') = 'string'
        THEN jsonb_set(${base}, '{text}', to_jsonb(${text}))
        ELSE ${base} END`;
  };

  const withoutMention = sql`(jsonb_set(${workflowEvents.metadata}, '{mentions}', (${workflowEvents.metadata} -> 'mentions') - ${targetUserId}::text) #- ARRAY['mentionIdentifiers', ${targetUserId}::text])`;
  await tx
    .update(workflowEvents)
    .set({
      metadata:
        rewrites.length > 0
          ? rewriteText(rewrites, withoutMention)
          : withoutMention,
    })
    .where(
      and(
        eq(workflowEvents.tenantId, tenantId),
        sql`jsonb_typeof(${workflowEvents.metadata} -> 'mentions') = 'array'`,
        sql`${workflowEvents.metadata} -> 'mentions' ? ${targetUserId}::text`,
      ),
    );

  // Pass 2 runs after pass 1, so comments pass 1 already rewrote no longer match.
  // The text-wide pass is stricter about ids than pass 1 (3+ characters, but
  // only in comments that already mention the target): a short id would match
  // a bare word anywhere. Zitadel ids are ~18 digits.
  const identifierRewrites = rewrites.filter(
    (r) =>
      r.kind === "email" ||
      (r.kind === "id" && targetUserId.length >= MIN_TEXT_SCAN_ID_LENGTH),
  );
  if (identifierRewrites.length === 0) return;
  const text = sql`${workflowEvents.metadata} ->> 'text'`;
  const contains = identifierRewrites.map(
    (r) =>
      sql`${text} ${sql.raw(r.flags.includes("i") ? "~*" : "~")} ${r.pattern}::text`,
  );
  await tx
    .update(workflowEvents)
    .set({
      metadata: rewriteText(
        identifierRewrites,
        sql`${workflowEvents.metadata}`,
      ),
    })
    .where(
      and(
        eq(workflowEvents.tenantId, tenantId),
        sql`${workflowEvents.metadata} ->> 'type' = 'comment'`,
        sql`jsonb_typeof(${workflowEvents.metadata} -> 'text') = 'string'`,
        or(...contains),
      ),
    );
}
