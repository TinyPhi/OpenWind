import { Worker } from "@platform/telemetry";
import { sql, type SQL } from "drizzle-orm";
import {
  readOutboundNotificationsEnabled,
  withTenantContext,
} from "@platform/db";
import { isTenantTrialActive } from "@platform/auth";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import {
  NmsError,
  WhatsAppTemplateError,
  buildNmsIdempotencyKey,
  getAllWhatsAppSummaryTargets,
  isWhatsAppServerEnabled,
  loadWhatsAppSender,
  maskPhone,
  resolveWhatsAppTemplate,
  summaryScheduleToCron,
  type ResolvedWhatsAppTemplate,
  type SummarySchedule,
} from "@platform/notifications";
import { computeNextFireAt, computePreviousFireAt } from "@platform/scheduler";
import { connection, notifyWhatsAppSummaryQueue } from "./queues.js";
import { validateActiveTenant } from "./tenant-guard.js";
import { forEachTenant, listSweepTenants } from "./tenant-sweep.js";
import {
  WhatsAppMembershipUnknownError,
  getWhatsAppMemberIds,
} from "./whatsapp-membership.js";

/**
 * WhatsApp ticket summary ("ticket.summary" in each organisation's template
 * mapping, tenant_messaging_credentials.templates).
 * Each user picks when it comes (Settings → Notifications: daily, weekly or
 * monthly at a time, or off); a user who never chose gets the server default,
 * NOTIFY_WHATSAPP_SUMMARY_CRON (every Monday 10:00), all in
 * NOTIFY_WHATSAPP_SUMMARY_TIMEZONE. A sweep every 5 minutes sends the
 * summaries whose time fell in the last 5 minutes. Nothing is sent to a user
 * whose counts are all 0.
 *
 *   summary.date          today, e.g. "Mon 2 Nov"
 *   summary.open          open tickets assigned to them (not in a final state)
 *   summary.high          of those, High or Critical severity
 *   summary.overdue       of the open ones, due date already passed
 *   summary.due_period    "by <next summary date>"
 *   summary.due_upcoming  of the open ones, due from now until the next summary
 *   summary.due_count     of the open ones, due before the next summary,
 *                         overdue included (the first template version)
 *   summary.period        "since <previous summary date>"
 *   summary.new_assigned  tickets assigned to them since then
 *   summary.severity_up   their tickets whose severity went up since then
 */

const SUMMARY_ALERT = "ticket.summary";
const SCHEDULER_ID = "whatsapp-summary";

// How often the sweep runs. User times are in 30-minute steps, so any
// divisor of 30 works; 5 also covers a default cron at a :05-style minute.
const SWEEP_MINUTES = 5;
const SWEEP_MS = SWEEP_MINUTES * 60_000;
const SWEEP_CRON = `*/${SWEEP_MINUTES} * * * *`;

export interface SummaryCounts {
  open: number;
  high: number;
  overdue: number;
  dueUpcoming: number;
  newAssigned: number;
  severityUp: number;
}

/** "Mon 2 Nov", in the summary's timezone. */
export function shortDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  })
    .format(date)
    .replace(",", "");
}

/** The sweep slot `now` falls in, so a retried sweep sees the same slot. */
export function sweepSlot(now: Date): Date {
  return new Date(Math.floor(now.getTime() / SWEEP_MS) * SWEEP_MS);
}

/** The user's cron, the server default when they never chose, null when off. */
export function summaryCron(schedule: SummarySchedule | null): string | null {
  return schedule === null
    ? env.NOTIFY_WHATSAPP_SUMMARY_CRON
    : summaryScheduleToCron(schedule);
}

function severityRank(column: SQL): SQL {
  return sql`CASE ${column} WHEN 'low' THEN 1 WHEN 'medium' THEN 2 WHEN 'high' THEN 3 WHEN 'critical' THEN 4 ELSE 0 END`;
}

async function readCounts(
  tenantId: string,
  userId: string,
  now: Date,
  since: Date,
  nextSummary: Date,
): Promise<SummaryCounts> {
  // "Open" = not deleted and not in a final (closed) state of its workflow.
  const open = sql`ei.tenant_id = ${tenantId}
    AND ei.assigned_to = ${userId}
    AND ei.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM workflow_states ws
      WHERE ws.tenant_id = ei.tenant_id
        AND ws.workflow_id = ei.workflow_id
        AND ws.name = ei.current_state
        AND ws.is_terminal
    )`;
  const rows = await withTenantContext(tenantId, (tx) =>
    tx.execute<{
      open: number;
      high: number;
      overdue: number;
      due_upcoming: number;
      new_assigned: number;
      severity_up: number;
    }>(sql`
      SELECT
        (SELECT count(*)::int FROM entity_instances ei WHERE ${open}) AS open,
        (SELECT count(*)::int FROM entity_instances ei
           WHERE ${open} AND ei.severity IN ('high', 'critical')) AS high,
        (SELECT count(*)::int FROM entity_instances ei
           WHERE ${open} AND ei.due_date IS NOT NULL
             AND ei.due_date < ${now.toISOString()}) AS overdue,
        (SELECT count(*)::int FROM entity_instances ei
           WHERE ${open} AND ei.due_date IS NOT NULL
             AND ei.due_date >= ${now.toISOString()}
             AND ei.due_date < ${nextSummary.toISOString()}) AS due_upcoming,
        (SELECT count(DISTINCT n.id)::int
           FROM notification_recipients nr
           JOIN notifications n ON n.id = nr.notification_id
          WHERE nr.tenant_id = ${tenantId}
            AND nr.user_id = ${userId}
            AND n.type = 'entity.assigned'
            AND n.created_at >= ${since.toISOString()}) AS new_assigned,
        (SELECT count(DISTINCT we.instance_id)::int
           FROM workflow_events we
           JOIN entity_instances ei ON ei.id = we.instance_id
          WHERE we.tenant_id = ${tenantId}
            AND ei.assigned_to = ${userId}
            AND ei.deleted_at IS NULL
            AND we.metadata ->> 'type' = 'severity_changed'
            AND we.created_at >= ${since.toISOString()}
            AND ${severityRank(sql`we.metadata ->> 'severity'`)}
              > ${severityRank(sql`we.metadata ->> 'previousSeverity'`)}
        ) AS severity_up
    `),
  );
  const row = rows[0];
  return {
    open: row?.open ?? 0,
    high: row?.high ?? 0,
    overdue: row?.overdue ?? 0,
    dueUpcoming: row?.due_upcoming ?? 0,
    newAssigned: row?.new_assigned ?? 0,
    severityUp: row?.severity_up ?? 0,
  };
}

function isEmpty(c: SummaryCounts): boolean {
  return (
    c.open === 0 &&
    c.high === 0 &&
    c.overdue === 0 &&
    c.dueUpcoming === 0 &&
    c.newAssigned === 0 &&
    c.severityUp === 0
  );
}

/**
 * Sends the summary to every user whose own schedule fired in the 5-minute
 * slot ending at `now`. Throws only when a retry can help.
 */
export async function runWhatsAppSummary(
  now: Date = new Date(),
): Promise<void> {
  if (!isWhatsAppServerEnabled()) return;
  // A failed lookup throws, so the slot is retried instead of skipped.
  if (!(await readOutboundNotificationsEnabled())) {
    logger.info(
      {},
      "WhatsApp summary: skipped — outbound notifications are off",
    );
    return;
  }

  const slot = sweepSlot(now);
  const timeZone = env.NOTIFY_WHATSAPP_SUMMARY_TIMEZONE;
  const today = shortDate(slot, timeZone);

  // Tenants come from the shared sweep helpers (issue #1078): every tenant
  // that is not deleted, each one's work in its own tenant context, and one
  // tenant's failure is logged without stopping the others.
  const activeTrial = (await listSweepTenants()).filter((tenant) =>
    isTenantTrialActive(tenant.trialEndsAt?.getTime() ?? null),
  );

  let retryable: unknown = null;
  let sent = 0;
  const { failedTenantIds } = await forEachTenant(
    "WhatsApp summary",
    activeTrial.map((tenant) => tenant.id),
    async (tenantId) => {
      const targets = await withTenantContext(tenantId, (tx) =>
        getAllWhatsAppSummaryTargets(tx, tenantId),
      );
      // Only users whose summary time is in this slot: (slot - 5 min, slot].
      const due = targets.flatMap((target) => {
        const cron = summaryCron(target.schedule);
        if (cron === null) return [];
        const firedAt = computePreviousFireAt(cron, timeZone, slot);
        return firedAt.getTime() > slot.getTime() - SWEEP_MS
          ? [{ ...target, cron, firedAt }]
          : [];
      });
      if (due.length === 0) return;
      if (!(await validateActiveTenant(tenantId, "WhatsApp summary"))) return;

      // Nobody removed from the organisation gets a summary until added back
      // (owner decision 2026-12-10). Unknown (Zitadel unreachable) = skip this
      // organisation and retry the run.
      const members = await getWhatsAppMemberIds(tenantId);
      if (members === null) {
        logger.warn(
          { tenantId },
          "WhatsApp summary: could not read the organisation's members",
        );
        retryable = new WhatsAppMembershipUnknownError();
        return;
      }

      // The organisation's own NMS key and templates (ADR-025 Decision 6);
      // none saved = WhatsApp unavailable for it.
      let sender;
      try {
        sender = await loadWhatsAppSender(tenantId);
      } catch (err) {
        // One organisation's key that cannot be read (e.g. OpenBao down) must
        // not stop the others; the run is retried after the sweep.
        logger.warn(
          { tenantId },
          "WhatsApp summary: could not read the organisation's credentials",
        );
        retryable = err;
        return;
      }
      if (sender === null) return;
      const { client, templates } = sender;

      for (const { userId, phone, cron, firedAt } of due) {
        if (!members.has(userId)) continue;
        // The fire before this one starts the "since" period; the next fire
        // ends the "due" one.
        const since = computePreviousFireAt(
          cron,
          timeZone,
          new Date(firedAt.getTime() - 60_000),
        );
        const nextSummary = computeNextFireAt(cron, timeZone, firedAt);
        const counts = await readCounts(
          tenantId,
          userId,
          slot,
          since,
          nextSummary,
        );
        if (isEmpty(counts)) continue;

        let template: ResolvedWhatsAppTemplate;
        try {
          template = resolveWhatsAppTemplate(
            SUMMARY_ALERT,
            {
              "summary.date": today,
              "summary.open": String(counts.open),
              "summary.high": String(counts.high),
              "summary.overdue": String(counts.overdue),
              "summary.due_period": `by ${shortDate(nextSummary, timeZone)}`,
              "summary.due_upcoming": String(counts.dueUpcoming),
              "summary.due_count": String(counts.overdue + counts.dueUpcoming),
              "summary.period": `since ${shortDate(since, timeZone)}`,
              "summary.new_assigned": String(counts.newAssigned),
              "summary.severity_up": String(counts.severityUp),
            },
            templates,
          );
        } catch (err) {
          if (err instanceof WhatsAppTemplateError) {
            // Templates are per organisation: skip this one, not the run.
            logger.warn(
              { tenantId, reason: err.message },
              "WhatsApp summary: not sent — template not configured",
            );
            return;
          }
          throw err;
        }

        try {
          const result = await client.send({
            recipient: phone,
            templateId: template.templateId,
            language: template.language,
            ...(template.components !== undefined
              ? { components: template.components }
              : {}),
            // One key per scheduled send: a retry is deduped, the next
            // scheduled summary (even later the same day) is not.
            idempotencyKey: buildNmsIdempotencyKey(
              `summary:${tenantId}:${userId}:${firedAt.toISOString()}`,
              phone,
            ),
          });
          sent += 1;
          logger.info(
            {
              tenantId,
              userId,
              taskId: result.taskId,
              duplicate: result.duplicate,
              phone: maskPhone(phone),
            },
            "WhatsApp summary: accepted by NMS",
          );
        } catch (err) {
          if (err instanceof NmsError && !err.retryable) {
            logger.warn(
              { tenantId, userId, code: err.code, phone: maskPhone(phone) },
              "WhatsApp summary: NMS refused it — not retrying",
            );
            continue;
          }
          retryable = err;
        }
      }
    },
  );
  if (sent > 0 || failedTenantIds.length > 0) {
    logger.info(
      { sent, failedTenants: failedTenantIds.length },
      "WhatsApp summary: run finished",
    );
  }
  if (retryable !== null) throw retryable;
}

export const whatsAppSummaryWorker = new Worker(
  "notify-whatsapp-summary",
  async () => runWhatsAppSummary(),
  { connection },
);

whatsAppSummaryWorker.on("failed", (job, err) => {
  logger.error(
    { attempts: job?.attemptsMade, err: err.message },
    "WhatsApp summary: failed",
  );
});

/**
 * Registers (or updates in place) the 5-minute sweep. Each user's own
 * schedule decides who gets a summary in a given sweep.
 */
export async function scheduleWhatsAppSummary(): Promise<void> {
  if (!env.NOTIFY_WHATSAPP_ENABLED) {
    await notifyWhatsAppSummaryQueue.removeJobScheduler(SCHEDULER_ID);
    return;
  }
  await notifyWhatsAppSummaryQueue.upsertJobScheduler(
    SCHEDULER_ID,
    { pattern: SWEEP_CRON, tz: env.NOTIFY_WHATSAPP_SUMMARY_TIMEZONE },
    { name: "sweep" },
  );
  // No config values in this line: CodeQL treats every env-derived string as
  // sensitive (js/clear-text-logging), and the settings are in the config.
  logger.info("WhatsApp summary: scheduled");
}

export function stopWhatsAppSummaryWorker(): Promise<void> {
  return whatsAppSummaryWorker.close();
}
