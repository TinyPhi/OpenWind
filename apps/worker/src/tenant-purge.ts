/**
 * Tenant purge worker — hard-deletes all data for a tenant scheduled for deletion.
 *
 * Triggered by a delayed BullMQ job (default 30-day delay) enqueued by
 * `scheduleTenantDeletion` in the API's tenant lifecycle service.
 *
 * FK-safe deletion order (children before parents):
 *   [privileged pre-step: admin_audit_log anonymized in place, not deleted -- spec R9,
 *    #860 (before tenant_users goes); scheduleExecutions, savedViews — see below]
 *   notificationRecipients → notifications → ticketLabels → labels
 *   → entityInstanceTags → ticketAlerts → accessRequests → attachments
 *   → files (DB rows) → scheduleRules → notificationPolicies → onCallSchedules
 *   → services → teams → orgDirectorySyncRuns → orgEmployees
 *   → workflowTransitions → workflowStates → workflowEvents
 *   → workflows → entityRelations → entityInstances → entityFields → entityTypes
 *   → automationExecutions → automationRules → deadLetterEvents → outboxEvents
 *   → connectorDeliveryAttempts → connectorCredentials → apiKeys → tenantUsers
 *   → viewConfigs → pluginErrors → installedPlugins → idempotencyKeys
 *   → tenant.status = 'purged' (WhatsApp consent/summary keys stripped from config)
 *   then on-disk files purged (best-effort, outside DB transaction)
 *   then sandbox handover Redis key deleted (T14, best-effort, no-op for a real tenant)
 *
 * Plugin data (3B, docs/specs/plugin-system.md R13): plugin-authored tables live
 * in per-plugin Postgres schemas (plugin_<slug>), not in this file's own FK
 * graph — a plugin's schema is shared by every tenant with that plugin
 * installed, so deleting a tenant must delete only that tenant's rows within
 * each installed plugin's schema, never drop the schema itself. This runs via
 * purgeTenantDataFromPluginSchema's own raw connection (same
 * "compensating design" as runPluginMigration — it does not share this
 * function's withTenantContext transaction), BEFORE the platform-tracked
 * installedPlugins/pluginErrors rows are deleted below, since those rows are
 * what list which plugin schemas to purge in the first place.
 *
 * Each DB step uses `withTenantContext` so RLS policies pass for the target tenant.
 * `tenants` has no RLS; its status flip goes through withTenantLifecycleContext (0143).
 * `admin_audit_log` has RLS (migration 0011) granting app_user INSERT+SELECT only
 * (append-only invariant) -- anonymization runs in withTenantPurgeContext (0144), whose
 * role may UPDATE only the person-identifying columns, under this tenant's RLS context.
 * `workflow_states`/`workflow_transitions` gained RLS and a `tenant_id` column in
 * ADR-007 (migration 0037) — their deletes below now filter by `tenant_id` directly
 * (in addition to the pre-existing `inArray(workflowId, wfIds)` filter), matching every
 * other table in this function.
 *
 * Privileged pre-step (#635): two tables can't be deleted through app_user.
 * `schedule_executions` is append-only (INSERT+SELECT grant, migration 0102),
 * and `saved_views`'s RLS policy also requires `user_id = app.user_id`, which a
 * tenant-wide purge has no single value for. Both are deleted in
 * withTenantPurgeContext (migration 0144) with an explicit tenant_id filter,
 * before the main transaction (schedule_executions → schedule_rules is ON
 * DELETE RESTRICT). These once ran on plain `db`, assumed to be privileged; on
 * an app_user connection they failed or, with no tenant context, RLS made them
 * match nothing.
 *
 * Coverage is enforced by tests/isolation/tenant-purge-full-coverage and the
 * erasure coverage guard, which read PURGED_TENANT_TABLES and
 * ERASURE_EXEMPT_TABLES below: every tenant-scoped table must appear in one of
 * them. Add a new tenant table to this purge (or exempt it with a reason) in
 * the same PR that creates it.
 *
 * The job is idempotent: re-running after partial failure is safe because
 * each DELETE targets by tenant_id and missing rows are a no-op.
 */

import { Worker, supersetErasureTotal } from "@platform/telemetry";
import {
  readSupersetSelfcheck,
  resolveSupersetErasureMode,
  supersetErasureOwed,
  supersetErasureOpenedUnverified,
} from "@platform/redis";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  withTenantLifecycleContext,
  withTenantPurgeContext,
  withEventLogMaintenanceContext,
  purgeTenantDataFromPluginSchema,
  openSupersetErasureRequest,
} from "@platform/db";
import {
  tenants,
  files,
  viewConfigs,
  apiKeys,
  registeredServices,
  tenantUsers,
  connectorCredentials,
  installedPlugins,
  pluginErrors,
  pluginDefinitions,
  tenantSettings,
  tenantMessagingCredentials,
  tenantModuleVersions,
  tenantPackVersions,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
  unmatchedPeople,
  eventSubscriptions,
  eventSubscriptionDeliveries,
  eventSubscriptionAttempts,
  workItemEventSequences,
} from "@platform/db";
import { env, supersetErasureMode } from "@platform/config";
import { logger } from "@platform/logger";
import { writeAuditEntry, anonymizeAuditLogForTenant } from "@platform/audit";
import { deleteTenantFiles } from "@platform/files";
import { deleteSandboxHandoverCredentials } from "@platform/auth";
import { WHATSAPP_PERSONAL_CONFIG_KEYS } from "@platform/notifications";
import { connection } from "./queues.js";
import { enqueueSupersetCacheFlush } from "./superset-cache-flush.js";
import { enqueueSupersetErasure } from "./superset-erasure.js";

import {
  entityInstances,
  entityRelations,
  entityFields,
  entityTypes,
  workflows,
  workflowStates,
  workflowTransitions,
  workflowEvents,
  automationRules,
  automationExecutions,
  outboxEvents,
  deadLetterEvents,
  connectorDeliveryAttempts,
  idempotencyKeys,
  ticketAlerts,
  accessRequests,
  attachments,
  notifications,
  notificationRecipients,
  savedViews,
  labels,
  ticketLabels,
  entityInstanceTags,
  teams,
  teamMembers,
  services,
  onCallSchedules,
  onCallRotations,
  onCallScheduleNotices,
  notificationPolicies,
  scheduleRules,
  scheduleExecutions,
  orgEmployees,
  orgDirectorySyncRuns,
} from "@platform/db";

const QUEUE_NAME = "tenant-purge";

/** Every tenant-scoped table this purge deletes from (SQL names). */
export const PURGED_TENANT_TABLES: readonly string[] = [
  "org_directory_sync_runs",
  "org_employees",
  "schedule_executions",
  "saved_views",
  "notification_recipients",
  "notifications",
  "ticket_labels",
  "labels",
  "entity_instance_tags",
  "ticket_alerts",
  "access_requests",
  "attachments",
  "files",
  "schedule_rules",
  "notification_policies",
  "on_call_schedule_notices",
  "on_call_schedules",
  "on_call_rotations",
  "services",
  "team_members",
  "teams",
  "workflow_transitions",
  "workflow_states",
  "workflow_events",
  "workflows",
  "entity_relations",
  "entity_instances",
  "entity_fields",
  "entity_types",
  "automation_executions",
  "automation_rules",
  "dead_letter_events",
  "outbox_events",
  "connector_delivery_attempts",
  "connector_credentials",
  "api_keys",
  "registered_services",
  "tenant_users",
  "view_configs",
  "plugin_errors",
  "installed_plugins",
  "idempotency_keys",
  "tenant_settings",
  "tenant_messaging_credentials",
  "tenant_module_versions",
  "tenant_pack_versions",
  "outbound_data_register_notices",
  "outbound_data_register_entries",
  "unmatched_people",
  "event_subscription_attempts",
  "event_subscription_deliveries",
  "event_subscriptions",
  "work_item_event_sequences",
];

/**
 * Tenant-scoped tables deliberately kept after a purge, with the reason
 * (docs/specs/gdpr-erasure-coverage.md §C, decided 2026-09-27).
 */
export const ERASURE_EXEMPT_TABLES: Readonly<Record<string, string>> = {
  admin_audit_log:
    "anonymized in place, not deleted — operational history survives (Phase G spec R9)",
  admin_audit_log_daily_rollup:
    "aggregate counts only (resource_type/action/day), no personal data",
  tenant_usage_daily:
    "metering counts only, no personal data; retained for billing records",
  superset_erasure_requests:
    "what Superset still owes this tenant's erasure (#1212); kept until Superset has finished, and a closed row holds no identifier (CHECK)",
};

type PurgeJobData = { tenantId: string };

// What this worker may assume about Superset: the local setting and, when it does not say Stage 2 is on,
// Superset's own last self-check (#1137). Read once per purge run, so the request written with
// purge.completed and the decision to queue the erasure afterwards cannot disagree (#1212).
async function resolveSupersetState(): Promise<
  ReturnType<typeof resolveSupersetErasureMode>
> {
  const localMode = supersetErasureMode(env);
  return resolveSupersetErasureMode(
    localMode,
    localMode === "full" ? null : await readSupersetSelfcheck(),
  );
}

// Everything that lives outside the database and runs after the purge commits. Each step is
// best-effort and idempotent, so a retried job can safely run it again: a crash after the status
// flip to 'purged' would otherwise leave the files and the Redis handover key behind, because a
// retry returns early on a purged tenant.
async function cleanUpOutsideDatabase(
  tenantId: string,
  superset?: ReturnType<typeof resolveSupersetErasureMode>,
): Promise<void> {
  // M3: delete on-disk files after DB transaction commits (best-effort). Wrapped so a
  // transient failure here (review finding, PR #828) doesn't fail the job and leave the
  // already-committed DB purge + audit entry above looking like a failed run -- the
  // on-disk bytes are genuinely best-effort, not part of the transactional guarantee.
  try {
    await deleteTenantFiles(tenantId);
  } catch (err) {
    logger.error(
      { tenantId, err },
      "tenant-purge: file deletion failed (best-effort, continuing)",
    );
  }

  // T14 (docs/specs/multi-org-sandbox.md) -- the sandbox handover artifact (seeded admin
  // password) lives in Redis with its own 7-day TTL (packages/auth/src/
  // sandbox-handover-store.ts), outside this function's DB transaction entirely. Without
  // this, a purged sandbox's credentials would stay retrievable from Redis for up to 7
  // more days, relying solely on the TTL -- R8's "delete this org's data" means now. A
  // no-op for a real (non-sandbox) tenant, which never had a handover key in the first
  // place. Wrapped for the same reason as deleteTenantFiles above (review finding, PR
  // #828) -- a Redis blip here must not fail a purge whose DB work already succeeded.
  try {
    await deleteSandboxHandoverCredentials(tenantId);
  } catch (err) {
    logger.error(
      { tenantId, err },
      "tenant-purge: handover credentials deletion failed (best-effort, continuing)",
    );
  }

  // #728: Superset caches query results (including this tenant's) under keys that are not
  // namespaced by tenant, so the cache is flushed once after the purge. Never throws.
  await enqueueSupersetCacheFlush(tenantId, "tenant_purged");

  // #728: with Stage 2 on, Superset holds this tenant's user accounts, queries and logs. The
  // erasure retries until it finishes and records the outcome. If it cannot even be queued, this
  // purge job fails so its own retry (the "already purged" path) queues it again.
  //
  // #1137: "on" is what Superset reports (the worker self-check), not only this process's own
  // SUPERSET_DEPLOYMENT / SUPERSET_OAUTH_CLIENT_ID. With SUPERSET_DEPLOYMENT=off nothing waits on
  // Superset. When the deployment is on, this process says Stage 2 is off and Superset has not confirmed
  // that, the purge must not look finished: it fails, so the job shows as failed (and its retry
  // looks again) instead of leaving a tenant's Superset accounts behind with no signal.
  const resolved = superset ?? (await resolveSupersetState());
  const { mode, verified, overridden } = resolved;
  // #1212: a retry of a purge whose first run predates requests (or ran while Superset was off)
  // still records what Superset owes before anything is queued. The first run (which passes
  // `superset`) already wrote it with purge.completed. Idempotent: an existing request keeps its
  // earlier requested_at.
  if (!superset && supersetErasureOwed(resolved)) {
    await withTenantContext(tenantId, (tx) =>
      openSupersetErasureRequest(tx, {
        tenantId,
        target: { kind: "tenant" },
        requestedAt: new Date(),
        openedUnverified: supersetErasureOpenedUnverified(resolved),
      }),
    );
  }
  if (overridden) {
    logger.error(
      { tenantId },
      "tenant-purge: Superset reports Stage 2 is on but the worker has SUPERSET_DEPLOYMENT off or no SUPERSET_OAUTH_CLIENT_ID; erasing in Superset anyway",
    );
  }
  if (mode === "full") {
    if (
      !(await enqueueSupersetErasure(
        { kind: "tenant", tenantId },
        { force: overridden },
      ))
    ) {
      throw new Error(
        "tenant-purge: the Superset erasure could not be queued; retrying the purge job",
      );
    }
  } else if (mode === "cache-only" && !verified) {
    supersetErasureTotal.add(1, { outcome: "unverified" });
    logger.error(
      { tenantId },
      "tenant-purge: Superset's Stage 2 state could not be confirmed, so it is not known whether Superset holds this tenant's accounts; see docs/runbooks/superset-erasure.md",
    );
    throw new Error(
      "tenant-purge: the Superset erasure could not be verified (no fresh self-check result); retrying the purge job",
    );
  }
}

export const tenantPurgeWorker = new Worker<PurgeJobData>(
  QUEUE_NAME,
  async (job) => {
    const { tenantId } = job.data;
    logger.info({ tenantId, jobId: job.id }, "tenant-purge: starting");

    // Verify tenant is still in 'deleted' state (idempotency guard)
    const [tenant] = await db
      .select({
        status: tenants.status,
        zitadelOrgId: tenants.zitadelOrgId,
        identityCleanupAt: tenants.identityCleanupAt,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) {
      logger.warn(
        { tenantId },
        "tenant-purge: tenant row not found — already purged",
      );
      return;
    }
    if (tenant.status === "purged") {
      // The DB purge already committed; a retry only finishes what runs after it.
      logger.warn(
        { tenantId },
        "tenant-purge: tenant already purged — retrying file, handover and cache cleanup",
      );
      await cleanUpOutsideDatabase(tenantId);
      return;
    }
    if (tenant.status !== "deleted") {
      logger.warn(
        { tenantId, status: tenant.status },
        "tenant-purge: tenant status is not 'deleted' — skipping",
      );
      return;
    }

    // R13: purge this tenant's rows from every installed plugin's schema
    // BEFORE deleting the installedPlugins rows that list which schemas to
    // look at. Uses purgeTenantDataFromPluginSchema's own raw connection —
    // does not share this function's withTenantContext transaction below.
    const installedPluginSlugs = await withTenantContext(tenantId, (tx) =>
      tx
        .select({ slug: pluginDefinitions.slug })
        .from(installedPlugins)
        .innerJoin(
          pluginDefinitions,
          eq(installedPlugins.pluginId, pluginDefinitions.id),
        )
        .where(eq(installedPlugins.tenantId, tenantId)),
    );

    for (const { slug } of installedPluginSlugs) {
      const { tablesPurged } = await purgeTenantDataFromPluginSchema(
        tenantId,
        slug,
      );
      logger.info(
        { tenantId, pluginSlug: slug, tablesPurged },
        "tenant-purge: plugin schema data purged",
      );
    }

    // Privileged pre-step (#635) — see header comment for why these two
    // tables can't go through app_user.
    // Archive the tenant's schedule rules first: the tick only fires active
    // rules, so no new schedule_executions row can land between this delete
    // and the main transaction's schedule_rules delete (RESTRICT FK). A tick
    // already mid-flight can still race once; the BullMQ retry then converges.
    // Workflow events are a FK child of entity_instances and workflows, so they go before
    // the main transaction. app_user cannot DELETE them (migration 0147).
    await withEventLogMaintenanceContext(tenantId, (tx) =>
      tx.delete(workflowEvents).where(eq(workflowEvents.tenantId, tenantId)),
    );

    // Privileged pre-steps + audit anonymization (#635, #860, #931) — executed in a
    // single atomic withTenantPurgeContext transaction so schedule/view pre-purge and
    // audit log anonymization commit together or roll back on transient failure.
    //
    // 1. Archive schedule rules first: tick only fires active rules (RESTRICT FK).
    // 2. Delete schedule executions and saved views (app_user cannot delete these).
    // 3. ADR-012 Phase G, spec R9: anonymize admin_audit_log rows in place before
    //    tenant_users is deleted below (#860), preserving operational history while
    //    redacting person identifiers.
    await withTenantPurgeContext(tenantId, async (tx) => {
      await tx
        .update(scheduleRules)
        .set({ status: "archived" })
        .where(eq(scheduleRules.tenantId, tenantId));
      await tx
        .delete(scheduleExecutions)
        .where(eq(scheduleExecutions.tenantId, tenantId));
      await tx.delete(savedViews).where(eq(savedViews.tenantId, tenantId));
      // Outbound personal-data register (#1599, contract T21): app_user has no DELETE
      // on outbound_data_register_entries, so both tables are purged here before
      // connector_credentials and registered_services are deleted below.
      await tx
        .delete(outboundDataRegisterNotices)
        .where(eq(outboundDataRegisterNotices.tenantId, tenantId));
      await tx
        .delete(outboundDataRegisterEntries)
        .where(eq(outboundDataRegisterEntries.tenantId, tenantId));

      await anonymizeAuditLogForTenant(tx, tenantId);
    });

    await withTenantContext(tenantId, async (tx) => {
      // Notifications (recipients cascade, but are deleted explicitly so the
      // coverage list stays exact)
      await tx
        .delete(notificationRecipients)
        .where(eq(notificationRecipients.tenantId, tenantId));
      await tx
        .delete(notifications)
        .where(eq(notifications.tenantId, tenantId));

      // Per-record children of entity_instances — must precede it (NO ACTION FKs)
      await tx.delete(ticketLabels).where(eq(ticketLabels.tenantId, tenantId));
      await tx.delete(labels).where(eq(labels.tenantId, tenantId));
      await tx
        .delete(entityInstanceTags)
        .where(eq(entityInstanceTags.tenantId, tenantId));
      await tx.delete(ticketAlerts).where(eq(ticketAlerts.tenantId, tenantId));
      await tx
        .delete(accessRequests)
        .where(eq(accessRequests.tenantId, tenantId));

      // attachments → files is NO ACTION, so attachments go first
      await tx.delete(attachments).where(eq(attachments.tenantId, tenantId));

      // M3: DELETE file rows (not just mark deleted) — on-disk bytes are
      // purged after commit via a recursive tenant-directory removal
      await tx.delete(files).where(eq(files.tenantId, tenantId));
      logger.info({ tenantId }, "tenant-purge: file rows deleted");

      // Scheduler + on-call config (3E/3F). schedule_rules → workflows is
      // ON DELETE RESTRICT, so it must precede the workflow deletes below.
      await tx
        .delete(scheduleRules)
        .where(eq(scheduleRules.tenantId, tenantId));
      await tx
        .delete(notificationPolicies)
        .where(eq(notificationPolicies.tenantId, tenantId));
      await tx
        .delete(onCallScheduleNotices)
        .where(eq(onCallScheduleNotices.tenantId, tenantId));
      await tx
        .delete(onCallSchedules)
        .where(eq(onCallSchedules.tenantId, tenantId));
      await tx
        .delete(onCallRotations)
        .where(eq(onCallRotations.tenantId, tenantId));
      await tx.delete(services).where(eq(services.tenantId, tenantId));
      await tx.delete(teamMembers).where(eq(teamMembers.tenantId, tenantId));
      await tx.delete(teams).where(eq(teams.tenantId, tenantId));
      logger.info(
        { tenantId },
        "tenant-purge: scheduler + on-call data deleted",
      );

      // Org directory (docs/specs/org-directory.md T3/T12) -- no FK dependency on
      // anything else in this graph. org_employees.parent_id is self-referential
      // but this is a set-based DELETE over the whole tenant, so the self-FK never
      // blocks it (unlike a row-by-row delete, which would need root-to-leaf order).
      await tx
        .delete(orgDirectorySyncRuns)
        .where(eq(orgDirectorySyncRuns.tenantId, tenantId));
      await tx.delete(orgEmployees).where(eq(orgEmployees.tenantId, tenantId));
      logger.info({ tenantId }, "tenant-purge: org directory data deleted");

      // M1: workflow transitions + states, scoped by both workflow ID and tenant_id
      // (the latter added in ADR-007 — kept alongside the workflow ID list rather
      // than replacing it, since a workflow's own delete below is also scoped by
      // workflow_id via FK, not tenant_id directly).
      const tenantWorkflowIds = await tx
        .select({ id: workflows.id })
        .from(workflows)
        .where(eq(workflows.tenantId, tenantId));

      if (tenantWorkflowIds.length > 0) {
        const wfIds = tenantWorkflowIds.map((r) => r.id);
        await tx
          .delete(workflowTransitions)
          .where(
            and(
              inArray(workflowTransitions.workflowId, wfIds),
              eq(workflowTransitions.tenantId, tenantId),
            ),
          );
        await tx
          .delete(workflowStates)
          .where(
            and(
              inArray(workflowStates.workflowId, wfIds),
              eq(workflowStates.tenantId, tenantId),
            ),
          );
      }

      // Workflow definitions (FK → entity_types; must come before entityTypes)
      await tx.delete(workflows).where(eq(workflows.tenantId, tenantId));

      logger.info({ tenantId }, "tenant-purge: workflow data deleted");

      // Entity relations (FK child of entityInstances)
      await tx
        .delete(entityRelations)
        .where(eq(entityRelations.tenantId, tenantId));

      // Unmatched people (FK child of entityInstances and registeredServices)
      await tx
        .delete(unmatchedPeople)
        .where(eq(unmatchedPeople.tenantId, tenantId));

      // Entity instances
      await tx
        .delete(entityInstances)
        .where(eq(entityInstances.tenantId, tenantId));
      logger.info({ tenantId }, "tenant-purge: entity instances deleted");

      // Entity fields + types
      await tx.delete(entityFields).where(eq(entityFields.tenantId, tenantId));
      await tx.delete(entityTypes).where(eq(entityTypes.tenantId, tenantId));

      // Automation
      await tx
        .delete(automationExecutions)
        .where(eq(automationExecutions.tenantId, tenantId));
      await tx
        .delete(automationRules)
        .where(eq(automationRules.tenantId, tenantId));
      logger.info({ tenantId }, "tenant-purge: automation data deleted");

      // Outbox + dead-letter queue
      await tx
        .delete(deadLetterEvents)
        .where(eq(deadLetterEvents.tenantId, tenantId));
      await tx.delete(outboxEvents).where(eq(outboxEvents.tenantId, tenantId));

      // Event subscriptions (#1237) — delete attempts -> deliveries -> subscriptions
      // before registeredServices (event_subscriptions has composite FK to registered_services).
      await tx
        .delete(eventSubscriptionAttempts)
        .where(eq(eventSubscriptionAttempts.tenantId, tenantId));
      await tx
        .delete(eventSubscriptionDeliveries)
        .where(eq(eventSubscriptionDeliveries.tenantId, tenantId));
      await tx
        .delete(eventSubscriptions)
        .where(eq(eventSubscriptions.tenantId, tenantId));
      await tx
        .delete(workItemEventSequences)
        .where(eq(workItemEventSequences.tenantId, tenantId));

      // Connector delivery attempts (issue #365) + credentials + API keys
      await tx
        .delete(connectorDeliveryAttempts)
        .where(eq(connectorDeliveryAttempts.tenantId, tenantId));
      await tx
        .delete(connectorCredentials)
        .where(eq(connectorCredentials.tenantId, tenantId));
      await tx.delete(apiKeys).where(eq(apiKeys.tenantId, tenantId));
      await tx
        .delete(registeredServices)
        .where(eq(registeredServices.tenantId, tenantId));

      // Users + view config
      await tx.delete(tenantUsers).where(eq(tenantUsers.tenantId, tenantId));
      await tx.delete(viewConfigs).where(eq(viewConfigs.tenantId, tenantId));

      // Plugin tracking rows (R13) — the actual plugin-schema data was already
      // purged above, before this transaction started.
      await tx.delete(pluginErrors).where(eq(pluginErrors.tenantId, tenantId));
      await tx
        .delete(installedPlugins)
        .where(eq(installedPlugins.tenantId, tenantId));

      // ADR-012 Phase G, spec R10 -- idempotency_keys.response_body can
      // contain full ticket/comment content (PII), not just metadata, so
      // unlike admin_audit_log below, there's no operational-history reason
      // to keep a placeholder row here: deleted outright, not anonymized.
      await tx
        .delete(idempotencyKeys)
        .where(eq(idempotencyKeys.tenantId, tenantId));

      // Organization settings (#1158)
      await tx
        .delete(tenantSettings)
        .where(eq(tenantSettings.tenantId, tenantId));

      // The organisation's WhatsApp provider key, sender and templates (ADR-025
      // Decision 5/6). The ciphertext only decrypts for this tenant, but the
      // row has no purpose once the tenant is gone.
      await tx
        .delete(tenantMessagingCredentials)
        .where(eq(tenantMessagingCredentials.tenantId, tenantId));
      // Module versions (#1253): bookkeeping, no personal data, but the tenant is gone.
      await tx
        .delete(tenantModuleVersions)
        .where(eq(tenantModuleVersions.tenantId, tenantId));
      // Solution pack versions (#1474): bookkeeping, no personal data, but the tenant is gone.
      await tx
        .delete(tenantPackVersions)
        .where(eq(tenantPackVersions.tenantId, tenantId));
    });

    // Mark the tenant row as 'purged' (keeps a tombstone for audit trail, minus the sandbox
    // logo -- R12, an image the prospect supplied -- and minus the WhatsApp consent and summary
    // entries in config, which hold people's phone numbers: ADR-025 Decision 5). app_user can't
    // change tenants.status (#408); tenant_lifecycle_role can, and may clear logo (0155) and
    // config (0184). Only those keys are removed; the rest of config stays on the tombstone.
    await withTenantLifecycleContext((tx) =>
      tx
        .update(tenants)
        .set({
          status: "purged",
          logo: null,
          config: sql`COALESCE(${tenants.config}, '{}'::jsonb) - ARRAY[${sql.join(
            WHATSAPP_PERSONAL_CONFIG_KEYS.map((key) => sql`${key}`),
            sql`, `,
          )}]::text[]`,
          updatedAt: new Date(),
        })
        .where(and(eq(tenants.id, tenantId), eq(tenants.status, "deleted"))),
    );

    // G5: write purge completion to the audit log. Inside the tenant context:
    // on plain `db` RLS rejects the insert for app_user, failing the job
    // after the status flip above has committed, so every retry fails again.
    //
    // #1212: when Superset owes this tenant's erasure, the request commits in the same transaction,
    // so a purge that finished cannot be missing from what the sweep reads.
    // #1265: the purge does not touch the customer's Zitadel organisation, so say, in the record, that
    // an operator still has to (`pnpm identity:outstanding`, `pnpm identity:delete-org`).
    const identityOutstanding =
      tenant.zitadelOrgId !== null && tenant.identityCleanupAt === null;
    const superset = await resolveSupersetState();
    const supersetOwed = supersetErasureOwed(superset);
    await withTenantContext(tenantId, async (tx) => {
      await writeAuditEntry(tx, {
        tenantId,
        actorId: "system",
        actorType: "system",
        resourceType: "tenant",
        resourceId: tenantId,
        action: "purge.completed",
        afterSnapshot: { status: "purged" },
        metadata: {
          jobId: job.id,
          attemptsMade: job.attemptsMade,
          identityCleanup: identityOutstanding
            ? {
                outstanding: true,
                zitadelOrgId: tenant.zitadelOrgId,
                actionBy: "operator",
              }
            : { outstanding: false },
        },
      });
      if (supersetOwed) {
        await openSupersetErasureRequest(tx, {
          tenantId,
          target: { kind: "tenant" },
          requestedAt: new Date(),
          openedUnverified: supersetErasureOpenedUnverified(superset),
        });
      }
    });

    if (identityOutstanding) {
      logger.warn(
        { tenantId, zitadelOrgId: tenant.zitadelOrgId },
        "tenant-purge: the Zitadel organisation and its users are still there; an operator must delete the organisation (pnpm identity:delete-org)",
      );
    }
    logger.info(
      { tenantId },
      "tenant-purge: DB purge complete — tenant marked purged",
    );

    await cleanUpOutsideDatabase(tenantId, superset);

    logger.info({ tenantId }, "tenant-purge: complete");
  },
  {
    connection,
    concurrency: 1, // one purge at a time to avoid DB contention
  },
);

tenantPurgeWorker.on("failed", (job, err) => {
  if (!job) return;
  const isFinalAttempt = job.attemptsMade >= (job.opts.attempts ?? 1);
  logger.error(
    {
      jobId: job.id,
      tenantId: job.data.tenantId,
      err: String(err),
      attemptsMade: job.attemptsMade,
      isFinalAttempt,
    },
    "tenant-purge: job failed",
  );

  // G5: write purge failure to the audit log on the final attempt only (inside
  // the tenant context, same reason as the completion entry).
  if (isFinalAttempt) {
    void withTenantContext(job.data.tenantId, (tx) =>
      writeAuditEntry(tx, {
        tenantId: job.data.tenantId,
        actorId: "system",
        actorType: "system",
        resourceType: "tenant",
        resourceId: job.data.tenantId,
        action: "purge.failed",
        metadata: {
          err: String(err),
          jobId: job.id,
          attemptsMade: job.attemptsMade,
        },
      }),
    ).catch((auditErr: unknown) => {
      logger.error(
        { tenantId: job.data.tenantId, err: String(auditErr) },
        "tenant-purge: failed to write failure audit entry",
      );
    });
  }
});

export async function stopTenantPurgeWorker(): Promise<void> {
  await tenantPurgeWorker.close();
}
