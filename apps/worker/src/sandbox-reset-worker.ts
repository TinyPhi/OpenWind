/**
 * sandbox-reset-worker.ts
 *
 * T13 (docs/specs/multi-org-sandbox.md Phase 3, R7) — resets a sandbox tenant to a clean
 * working state without disturbing its identity. For each job:
 *  1. Verify the tenant still exists and is a sandbox (defensive, same convention as
 *     tenant-purge.ts's own idempotency guard -- the real check already happened in the API
 *     route before this job was enqueued).
 *  1b. Acquire the sandbox-lifecycle advisory lock (T22) and hold it for the rest of this
 *      function's work, released in a finally block. Review finding (PR #832): the lock
 *      was previously acquired and held by the API route across its
 *      `job.waitUntilFinished` call, tied to that call's TTL -- a reset that outran the
 *      TTL released the lock while the job kept running, letting a second concurrent
 *      request enqueue a second reset against the same tenant. The lock's critical
 *      section must match the job's actual execution, not the HTTP route's wait window,
 *      so the worker (which actually performs the wipe) now owns it. The route still does
 *      its own quick acquire-check-release before enqueueing, purely to return 409 fast in
 *      the common case -- the lock acquired here is what's actually authoritative.
 *  2. Cancel queued-but-not-yet-processed jobs for this tenant in the queues that could
 *     otherwise fire after reset and reference wiped data: automation follow-ups, SLA
 *     breach timers, and due-date reminders. Only waiting/delayed jobs are removed -- a job
 *     already active keeps running (it already has whatever data it needs in memory; racing
 *     to cancel it would risk a half-applied side effect, which is worse than letting one
 *     stale notification through).
 *  3. Wipe only business/module data for this tenant (R7: "tickets, workflow instances,
 *     automation-execution history") -- entity_types/workflows/workflow_states/
 *     workflow_transitions/automation_rules (module CONFIG, reinstalled identically by T9's
 *     installCoreModulesForSandbox) and every org/account-identity table (teams, services,
 *     on_call_schedules, notification_policies, tenant_users, api_keys,
 *     connector_credentials, installed_plugins, org_employees, schedule_rules, tenants
 *     itself) are deliberately NOT in RESET_TENANT_TABLES -- reset returns the sandbox to a
 *     clean DEMO state, not a freshly-provisioned one; a prospect's org chart, accounts, and
 *     admin-configured scheduler/on-call setup are not "business data" R7 asks to wipe.
 *  4. Re-seed module data via seedAllModulesData against the tenant's already-installed
 *     modules (tenants.config.installed_modules, written by installCoreModulesForSandbox at
 *     provisioning time) -- NOT a full module reinstall, since step 3 never touched
 *     entity_types/workflows/automation_rules.
 *  5. Audit the outcome (sandbox.reset_completed / .failed), once per job, same convention
 *     as sandbox-provisioning-worker.ts's auditOutcome.
 */

import { and, eq, isNotNull } from "drizzle-orm";
import { ensureSandboxUserRoles } from "@platform/auth";
import { env } from "@platform/config";
import {
  db,
  withTenantLifecycleContext,
  withTenantContext,
  withTenantPurgeContext,
  orgEmployees,
  withEventLogMaintenanceContext,
  tenants,
  acquireTenantAdvisoryLock,
  recordPlatformAdminAction,
} from "@platform/db";
import {
  teams,
  entityInstances,
  entityRelations,
  workflowEvents,
  automationExecutions,
  outboxEvents,
  deadLetterEvents,
  connectorDeliveryAttempts,
  idempotencyKeys,
  ticketAlerts,
  accessRequests,
  attachments,
  files,
  notifications,
  notificationRecipients,
  savedViews,
  labels,
  ticketLabels,
  entityInstanceTags,
  scheduleExecutions,
} from "@platform/db";
import { Worker } from "@platform/telemetry";
import { logger } from "@platform/logger";
import { writeAuditEntry } from "@platform/audit";
import { deleteTenantFiles } from "@platform/files";
import {
  automationQueue,
  slaQueue,
  dueDateQueue,
  dueDateApproachingQueue,
  connection,
} from "./queues.js";
import { installedModuleSlugs } from "./installed-modules.js";
import { seedAllModulesData } from "./sandbox-module-data-seed.js";
import { applyPack, assertApplicableTenant } from "./demo-pack/apply.js";
import { grantPersonaRoles } from "./demo-pack/grant-roles.js";
import { describePackLoadError } from "./demo-pack/failure-text.js";
import {
  loadPack,
  PackLoadError,
  resolvePackDir,
  type LoadedPack,
} from "./demo-pack/loader.js";

/**
 * Every table a reset deletes from (SQL names) -- business/module data only. Deliberately
 * narrower than tenant-purge.ts's PURGED_TENANT_TABLES: a reset is not an erasure, so this
 * list is NOT subject to the erasure-table-coverage-guard (that guard only requires every
 * tenant-scoped table appear in PURGED_TENANT_TABLES or ERASURE_EXEMPT_TABLES, which is
 * still true for every one of these -- reset is an additional, narrower operation on top).
 */
export const RESET_TENANT_TABLES: readonly string[] = [
  "notification_recipients",
  "notifications",
  "ticket_labels",
  "labels",
  "entity_instance_tags",
  "ticket_alerts",
  "access_requests",
  "attachments",
  "files",
  "workflow_events",
  "entity_relations",
  "entity_instances",
  "automation_executions",
  "dead_letter_events",
  "outbox_events",
  "connector_delivery_attempts",
  "saved_views",
  "schedule_executions",
  "idempotency_keys",
];

const QUEUE_NAME = "sandbox-reset";

type ResetJobData = {
  tenantId: string;
  requestedBy: string;
  /**
   * Change the sandbox to this demo pack, then re-apply it (ADR-022 Amendment 1, #1261). Absent: the recorded pack.
   * `null`: forget the recorded pack and reset without one, which is the way out when the recorded pack is no
   * longer installed on this host (every other reset would fail validating it, before wiping anything).
   */
  pack?: string | null;
  /**
   * Wipe and reseed only, never re-apply a pack. The demo-pack CLI sets it because it applies the pack itself right
   * after the wipe, and a second apply would refuse a tenant that already holds the pack's records.
   */
  skipPack?: boolean;
};

type JobLike = { id?: string | undefined; data: ResetJobData };

/**
 * Removes queued (waiting/delayed) jobs for this tenant from the queues that could
 * otherwise fire after reset and reference data this job is about to wipe. BullMQ has no
 * built-in "remove by tenantId" -- each queue's own jobs are inspected and filtered by
 * `job.data.tenantId`. Active jobs are left alone (see module doc comment).
 *
 * Deliberately scoped to automation/SLA/due-date queues only (review finding, PR #832) --
 * notification and outbox-delivery queues are NOT scanned here. Jobs in those queues reference
 * notification_recipients/outbox_events rows, which are wiped in the same reset transaction.
 * A queued job referencing a row this reset is about to wipe simply fails gracefully (row not
 * found) and logs an error; that is acceptable noise for an infrequent admin action with no
 * data-corruption risk, and R7 only names "scheduled notifications, automation follow-ups"
 * (the delayed/recurring kind these four queues hold), not immediate dispatch jobs. The four
 * queues scanned below are the ones that reference entity_instances directly and could produce
 * meaningful side effects (SLA escalations, automation follow-ups) against wiped data.
 */
async function cancelQueuedJobsForTenant(tenantId: string): Promise<number> {
  const queues = [
    automationQueue,
    slaQueue,
    dueDateQueue,
    dueDateApproachingQueue,
  ];
  let cancelled = 0;

  for (const queue of queues) {
    const jobs = await queue.getJobs(["waiting", "delayed"]);
    for (const job of jobs) {
      if ((job.data as { tenantId?: string }).tenantId !== tenantId) continue;
      try {
        await job.remove();
        cancelled++;
      } catch (err) {
        logger.error(
          { err, tenantId, queueName: queue.name, jobId: job.id },
          "sandbox reset: failed to cancel a queued job -- continuing",
        );
      }
    }
  }

  return cancelled;
}

async function auditOutcome(
  job: JobLike,
  action: "sandbox.reset_completed" | "sandbox.reset_failed",
  metadata: Record<string, unknown>,
): Promise<void> {
  // admin_audit_log is RLS-protected and the worker connects as app_user, so the write must
  // carry the tenant GUC -- on plain `db` the policy rejects it every time.
  await withTenantContext(job.data.tenantId, (tx) =>
    writeAuditEntry(tx, {
      tenantId: job.data.tenantId,
      actorId: job.data.requestedBy,
      actorType: "user",
      resourceType: "tenant",
      resourceId: job.data.tenantId,
      action,
      metadata: { jobId: job.id, ...metadata },
    }),
  );
}

async function tenantHasTeams(tenantId: string): Promise<boolean> {
  const rows = await withTenantContext(tenantId, (tx) =>
    tx
      .select({ id: teams.id })
      .from(teams)
      .where(eq(teams.tenantId, tenantId))
      .limit(1),
  );
  return rows.length > 0;
}

/**
 * Loads and checks the pack a reset will re-apply, BEFORE anything is wiped: a pack that is missing, does not
 * validate, or does not fit the sandbox's modules must fail the reset with the data still there, not after it is gone.
 * The messages are what the platform admin sees, so they carry the first problem and no filesystem path.
 */
async function loadPackForReset(
  tenantId: string,
  packId: string,
  installedModules: readonly string[],
  recordedPack: string | null,
): Promise<LoadedPack> {
  // A reset keeps a sandbox's teams, services, on-call and schedule rules (they are configuration, not business
  // data), and a pack's people are bound to those teams. So a second pack cannot be put on a sandbox that already
  // carries one: its apply is refused ("a member is already on a team the pack does not manage"), and by then the
  // wipe is done (found on the real stack). Both cases are refused here, before anything is deleted.
  if (recordedPack !== null && packId !== recordedPack) {
    throw new Error(
      `SANDBOX_RESET_PACK_SWITCH_UNSUPPORTED: this sandbox was built from "${recordedPack}" and a reset keeps that pack's teams and settings, so it cannot be switched to "${packId}"; create a new sandbox with that pack instead`,
    );
  }
  if (recordedPack === null && (await tenantHasTeams(tenantId))) {
    throw new Error(
      "SANDBOX_RESET_PACK_SANDBOX_NOT_EMPTY: this sandbox already has teams (from an earlier pack, or made by hand), which a reset keeps, so a pack cannot be added to it; create a new sandbox with the pack instead",
    );
  }
  let pack: LoadedPack;
  try {
    pack = await loadPack(resolvePackDir(env.DEMO_PACKS_DIR, packId));
  } catch (err) {
    if (err instanceof PackLoadError) {
      throw new Error(
        `SANDBOX_RESET_PACK_INVALID: ${describePackLoadError(err, packId)}`,
      );
    }
    logger.error(
      { err, tenantId, packId },
      "sandbox reset: could not read the demo pack",
    );
    throw new Error("SANDBOX_RESET_PACK_UNREADABLE");
  }
  // A pack that brings its own configuration must not land on a sandbox that also holds the standard modules: their
  // sample data would be reseeded beside it on every reset.
  if (
    pack.manifest.requiresModules.length === 0 &&
    installedModules.length > 0
  ) {
    throw new Error(
      `SANDBOX_RESET_PACK_MODULES_CONFLICT: this sandbox has the standard modules installed (${installedModules.join(", ")}) and "${pack.manifest.title}" brings its own configuration`,
    );
  }
  await assertApplicableTenant(tenantId, pack.manifest.requiresModules);
  return pack;
}

export async function processSandboxResetJob(job: JobLike): Promise<void> {
  const { tenantId } = job.data;
  logger.info({ tenantId, jobId: job.id }, "sandbox reset: starting");

  try {
    const [tenant] = await db
      .select({
        isSandbox: tenants.isSandbox,
        config: tenants.config,
        zitadelOrgId: tenants.zitadelOrgId,
        demoPack: tenants.demoPack,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) {
      logger.warn({ tenantId }, "sandbox reset: tenant row not found");
      throw new Error("SANDBOX_RESET_TENANT_NOT_FOUND");
    }
    if (!tenant.isSandbox) {
      logger.warn({ tenantId }, "sandbox reset: tenant is not a sandbox");
      throw new Error("SANDBOX_RESET_NOT_A_SANDBOX");
    }

    const clearPack = job.data.pack === null;

    // The lock comes first, and everything that decides what this reset does (the recorded pack, the installed modules,
    // whether the sandbox has teams) is read under it, so two resets close together cannot act on state the other has
    // just changed (review of #1384, S2). A refusal below still happens before anything is deleted.
    const lock = await acquireTenantAdvisoryLock(tenantId, "sandbox-lifecycle");
    if (!lock.acquired) {
      logger.warn(
        { tenantId },
        "sandbox reset: sandbox-lifecycle lock already held -- another lifecycle action is in progress",
      );
      throw new Error("SANDBOX_RESET_LOCK_NOT_ACQUIRED");
    }

    let cancelledJobCount: number;
    let auditPack: LoadedPack | undefined;
    let recordedPack: string | null = tenant.demoPack;
    try {
      const [current] = await db
        .select({ config: tenants.config, demoPack: tenants.demoPack })
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1);
      // A recorded pack that is now null is the current answer, not a reason to fall back to the earlier read.
      recordedPack = current ? current.demoPack : tenant.demoPack;
      const currentConfig = (current?.config ?? tenant.config ?? {}) as Record<
        string,
        unknown
      >;

      // ADR-022 Amendment 1 (#1261): the pack to put back after the wipe is the one asked for, else the one the
      // sandbox already has. Checked before anything is deleted.
      const packId =
        job.data.skipPack || clearPack
          ? undefined
          : (job.data.pack ?? recordedPack ?? undefined);
      const installedModules = installedModuleSlugs(currentConfig);
      const loadedPack =
        packId === undefined
          ? undefined
          : await loadPackForReset(
              tenantId,
              packId,
              installedModules,
              recordedPack,
            );
      auditPack = loadedPack;

      cancelledJobCount = await cancelQueuedJobsForTenant(tenantId);
      logger.info(
        { tenantId, cancelledJobCount },
        "sandbox reset: jobs cancelled",
      );

      // Privileged pre-step, same as tenant-purge.ts: schedule_executions is append-only
      // for app_user and saved_views' RLS policy requires user_id = app.user_id, which a
      // tenant-wide reset has no single value for. tenant_purge_role (migration 0144) may
      // delete both, under this tenant's RLS context. On plain `db` (app_user under compose)
      // the first delete was refused, so every reset failed before wiping anything.
      await withTenantPurgeContext(tenantId, async (tx) => {
        await tx
          .delete(scheduleExecutions)
          .where(eq(scheduleExecutions.tenantId, tenantId));
        await tx.delete(savedViews).where(eq(savedViews.tenantId, tenantId));
      });

      // Workflow events are an FK child of entity_instances; app_user cannot DELETE them
      // (migration 0147), so they go first through the maintenance context.
      await withEventLogMaintenanceContext(tenantId, (tx) =>
        tx.delete(workflowEvents).where(eq(workflowEvents.tenantId, tenantId)),
      );

      await withTenantContext(tenantId, async (tx) => {
        await tx
          .delete(notificationRecipients)
          .where(eq(notificationRecipients.tenantId, tenantId));
        await tx
          .delete(notifications)
          .where(eq(notifications.tenantId, tenantId));

        await tx
          .delete(ticketLabels)
          .where(eq(ticketLabels.tenantId, tenantId));
        await tx.delete(labels).where(eq(labels.tenantId, tenantId));
        await tx
          .delete(entityInstanceTags)
          .where(eq(entityInstanceTags.tenantId, tenantId));
        await tx
          .delete(ticketAlerts)
          .where(eq(ticketAlerts.tenantId, tenantId));
        await tx
          .delete(accessRequests)
          .where(eq(accessRequests.tenantId, tenantId));

        // attachments → files is NO ACTION, so attachments go first
        await tx.delete(attachments).where(eq(attachments.tenantId, tenantId));
        await tx.delete(files).where(eq(files.tenantId, tenantId));

        // entity_relations is an FK child of entity_instances
        await tx
          .delete(entityRelations)
          .where(eq(entityRelations.tenantId, tenantId));
        await tx
          .delete(entityInstances)
          .where(eq(entityInstances.tenantId, tenantId));

        await tx
          .delete(automationExecutions)
          .where(eq(automationExecutions.tenantId, tenantId));

        await tx
          .delete(deadLetterEvents)
          .where(eq(deadLetterEvents.tenantId, tenantId));
        await tx
          .delete(outboxEvents)
          .where(eq(outboxEvents.tenantId, tenantId));
        await tx
          .delete(connectorDeliveryAttempts)
          .where(eq(connectorDeliveryAttempts.tenantId, tenantId));

        await tx
          .delete(idempotencyKeys)
          .where(eq(idempotencyKeys.tenantId, tenantId));
      });
      logger.info({ tenantId }, "sandbox reset: business data wiped");

      // The stored files go with the rows that pointed at them, before anything is put back: a pack that ever
      // carried files must not have them deleted by a clean-up that runs after it was applied (review of #1384, S3).
      // Best-effort and outside the DB transaction, same convention as tenant-purge.ts's deleteTenantFiles call:
      // a transient storage failure must not fail a reset whose wipe already succeeded (#836).
      try {
        await deleteTenantFiles(tenantId);
      } catch (err) {
        logger.error(
          { tenantId, err },
          "sandbox reset: file deletion failed (best-effort, continuing)",
        );
      }

      // Reseeded records are assigned across the sandbox's people, as at provisioning. The
      // org chart holds their Zitadel ids (user_id is NULL only for the synthetic root).
      const people = await withTenantContext(tenantId, (tx) =>
        tx
          .select({ userId: orgEmployees.userId })
          .from(orgEmployees)
          .where(
            and(
              eq(orgEmployees.tenantId, tenantId),
              isNotNull(orgEmployees.userId),
            ),
          ),
      );
      const assigneeIds = people.flatMap((p) => (p.userId ? [p.userId] : []));
      await seedAllModulesData(tenantId, installedModules, assigneeIds);
      logger.info(
        { tenantId, installedModules },
        "sandbox reset: module data reseeded",
      );

      // The pack goes back in under the same lock, as the tenant through the engines. Accounts, the org chart,
      // teams, services and schedule rules survive a reset, so the pack's personas bind to the same people and its
      // configuration is matched by name rather than duplicated. A failure here fails the reset (audited with the
      // reason): the sandbox is left wiped, not half-filled, and the platform admin can run the reset again.
      if (loadedPack) {
        // The pack id is recorded BEFORE it is applied (review of #1384, G1). If the apply or a role grant then fails
        // after the pack's teams exist, the next reset finds this pack recorded and re-applies it; with the id only
        // recorded at the end it would be refused as "sandbox not empty" and the sandbox would be stuck. The version
        // is written only once everything has succeeded.
        if (recordedPack !== loadedPack.manifest.id) {
          await withTenantLifecycleContext((tx) =>
            tx
              .update(tenants)
              .set({ demoPack: loadedPack.manifest.id, demoPackVersion: null })
              .where(eq(tenants.id, tenantId)),
          );
        }
        // The engine's own error can carry a database message or a slice of pack content; the job's error is
        // shown to the platform admin, so the detail goes to the worker log and the audit entry gets a fixed line.
        const applied = await applyPack(loadedPack, { tenantId }).catch(
          (err: unknown) => {
            logger.error(
              { err, tenantId, jobId: job.id, pack: loadedPack.manifest.id },
              "sandbox reset: the demo pack did not apply",
            );
            throw new Error(
              `SANDBOX_RESET_PACK_APPLY_FAILED: "${loadedPack.manifest.id}" did not apply; the reason is in the worker log`,
            );
          },
        );
        const grants = await grantPersonaRoles(
          tenant.zitadelOrgId,
          applied.personas,
          ensureSandboxUserRoles,
          (line) => logger.info({ tenantId, jobId: job.id }, line.trim()),
        );
        if (grants.failed > 0) {
          throw new Error(
            `SANDBOX_RESET_PACK_ROLE_GRANT_FAILED: ${grants.failed} of the pack's people could not be given their role`,
          );
        }
        // Only the recorded pack and version change; the lifecycle role may write exactly these two columns.
        await withTenantLifecycleContext((tx) =>
          tx
            .update(tenants)
            .set({
              demoPack: loadedPack.manifest.id,
              demoPackVersion: String(loadedPack.manifest.version),
            })
            .where(eq(tenants.id, tenantId)),
        );
        logger.info(
          {
            tenantId,
            pack: loadedPack.manifest.id,
            version: loadedPack.manifest.version,
            records: applied.entities,
          },
          "sandbox reset: demo pack re-applied",
        );
      } else if (clearPack && recordedPack) {
        // Asked to forget the recorded pack (it is no longer installed, or the sandbox should stay empty).
        await withTenantLifecycleContext((tx) =>
          tx
            .update(tenants)
            .set({ demoPack: null, demoPackVersion: null })
            .where(eq(tenants.id, tenantId)),
        );
        logger.info(
          { tenantId, previousPack: recordedPack },
          "sandbox reset: recorded demo pack cleared",
        );
      }
    } finally {
      // Swallow a release failure rather than letting it mask the real result/error above --
      // same reasoning as packages/org-directory/src/sync.ts's identical pattern.
      try {
        await lock.release();
      } catch (releaseErr) {
        logger.error(
          { tenantId, releaseErr },
          "sandbox reset: failed to release sandbox-lifecycle lock",
        );
      }
    }

    await auditOutcome(job, "sandbox.reset_completed", {
      cancelledJobCount,
      ...(auditPack
        ? {
            pack: auditPack.manifest.id,
            packVersion: String(auditPack.manifest.version),
          }
        : {}),
      ...(clearPack ? { packCleared: recordedPack ?? null } : {}),
    });
    // T16 (ADR-022 Decision 7): platform-admin-level record, alongside admin_audit_log's
    // tenant-scoped entry above -- see @platform/db's recordPlatformAdminAction doc comment.
    // Best-effort (PR #859 review [C]): admin_audit_log above is the authoritative record;
    // a throw here must not turn a completed reset into a sandbox.reset_failed entry.
    await recordPlatformAdminAction({
      actorSub: job.data.requestedBy,
      action: "sandbox.reset",
      targetTenantId: tenantId,
    }).catch((err: unknown) => {
      logger.error(
        { err, tenantId, jobId: job.id },
        "sandbox reset: platform-admin audit record failed -- reset already completed",
      );
    });
    logger.info({ tenantId }, "sandbox reset: complete");
  } catch (err) {
    const message = err instanceof Error ? err.message : "UNKNOWN";
    await auditOutcome(job, "sandbox.reset_failed", { error: message }).catch(
      (auditErr: unknown) => {
        logger.error(
          { err: auditErr, tenantId, jobId: job.id },
          "sandbox reset: failed to audit failure",
        );
      },
    );
    throw err;
  }
}

let sandboxResetWorker: Worker<ResetJobData, void> | undefined;

/**
 * Starts consuming the reset queue. The worker process calls this; importing the module does not, so that
 * `demo:apply --wipe` can run one reset itself without also picking up (and abandoning) a queued one.
 */
export function startSandboxResetWorker(): void {
  sandboxResetWorker ??= new Worker<ResetJobData, void>(
    QUEUE_NAME,
    (job) => processSandboxResetJob(job),
    {
      connection,
      concurrency: 1,
      removeOnComplete: { age: 3_600 },
      removeOnFail: { age: 604_800 },
    },
  );
}

export async function stopSandboxResetWorker(): Promise<void> {
  await sandboxResetWorker?.close();
}
