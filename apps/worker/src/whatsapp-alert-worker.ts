import { Worker } from "@platform/telemetry";
import { and, eq, inArray } from "drizzle-orm";
import {
  entityInstances,
  notificationRecipients,
  withTenantContext,
  workflowStates,
} from "@platform/db";
import { getRedis } from "@platform/redis";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import {
  WhatsAppTemplateError,
  getWhatsAppCredentialsMetadata,
  getWhatsAppRecipientIds,
  isWhatsAppServerEnabled,
  isWhatsAppTicketNameEnabled,
  resolveWhatsAppTemplate,
} from "@platform/notifications";
import { buildRecordLink } from "./notification-templates.js";
import { connection } from "./queues.js";
import { validateActiveTenant } from "./tenant-guard.js";
import { queueWhatsAppAlert } from "./whatsapp-alert-flush.js";
import { WHATSAPP_ALERT_BY_EVENT_TYPE } from "./whatsapp-alert-events.js";

/**
 * WhatsApp ticket alerts, sent through NMS to the people an in-app
 * notification about a ticket goes to — only to those who turned WhatsApp
 * alerts on in their own Settings → Notifications, on the number they agreed
 * to. Enqueued by notification-worker.ts once per notification. This worker
 * decides who gets what; whatsapp-alert-flush.ts does the sending, after a
 * short per-person collect window (spacing, or one bundled message).
 *
 *   entity.assigned             → ticket.assigned   (High or Critical only)
 *   workflow.transitioned       → ticket.reopened   (closed → open, High or Critical only)
 *   entity.due_date_approaching → ticket.sla        (any severity)
 *   comment.mentioned           → ticket.mentioned  (High or Critical only)
 *
 * The template for each alert comes from the organisation's own mapping
 * (tenant_messaging_credentials.templates, ADR-025 Decision 7); the values it
 * can use are ticket.short_id ("#" + first 8 characters of the id, as the
 * ticket page shows it), ticket.severity, sla.status, ticket.link (the ticket
 * page path without the leading "/", for a URL button that ends in {{1}})
 * and, only when the organisation turned that option on (ADR-025 OQ-5 (c),
 * off by default), ticket.name. A template that needs ticket.name while the
 * option is off is skipped and logged, like a missing template.
 *
 * Only user ids are queued, never phone numbers: the flush reads each
 * person's consent and number when it sends.
 */

const ALERT_SEVERITIES: ReadonlySet<string> = new Set(["high", "critical"]);
const SEVERITY_ALWAYS_SENT: ReadonlySet<string> = new Set(["ticket.sla"]);

export interface WhatsAppAlertJobData {
  tenantId: string;
  notificationId: string;
  instanceId: string;
  // Absent on jobs queued before alerts were split by type; those are skipped.
  eventType?: string;
  fromState?: string;
  toState?: string;
}

function cooldownKey(
  tenantId: string,
  instanceId: string,
  alertKey: string,
  userId: string,
): string {
  return `whatsapp-alert:cooldown:${tenantId}:${instanceId}:${alertKey}:${userId}`;
}

/**
 * True when this notification may message this person about this ticket for
 * this kind of alert. The key holds the notification id that claimed the
 * window, so a retry of that same job still gets through.
 */
async function claimCooldown(
  tenantId: string,
  instanceId: string,
  alertKey: string,
  userId: string,
  notificationId: string,
): Promise<boolean> {
  const minutes = env.NOTIFY_WHATSAPP_COOLDOWN_MINUTES;
  if (minutes === 0) return true;
  const redis = getRedis();
  const key = cooldownKey(tenantId, instanceId, alertKey, userId);
  const claimed = await redis.set(
    key,
    notificationId,
    "EX",
    minutes * 60,
    "NX",
  );
  if (claimed === "OK") return true;
  return (await redis.get(key)) === notificationId;
}

interface TicketInfo {
  name: string;
  severity: string | null;
  dueDate: Date | null;
  workflowId: string | null;
}

async function readTicket(
  tenantId: string,
  instanceId: string,
): Promise<TicketInfo | null> {
  const [row] = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        fields: entityInstances.fields,
        severity: entityInstances.severity,
        dueDate: entityInstances.dueDate,
        workflowId: entityInstances.workflowId,
      })
      .from(entityInstances)
      .where(
        and(
          eq(entityInstances.id, instanceId),
          eq(entityInstances.tenantId, tenantId),
        ),
      )
      .limit(1),
  );
  if (!row) return null;
  const title = (row.fields as Record<string, unknown> | null)?.["title"];
  return {
    name:
      typeof title === "string" && title.trim() !== "" ? title : "your ticket",
    severity: row.severity ?? null,
    dueDate: row.dueDate ?? null,
    workflowId: row.workflowId ?? null,
  };
}

/** A move from a final (closed) state back to a non-final one. */
async function isReopen(
  tenantId: string,
  workflowId: string,
  fromState: string,
  toState: string,
): Promise<boolean> {
  const rows = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        name: workflowStates.name,
        isTerminal: workflowStates.isTerminal,
      })
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.tenantId, tenantId),
          eq(workflowStates.workflowId, workflowId),
          inArray(workflowStates.name, [fromState, toState]),
        ),
      ),
  );
  const terminal = new Map(rows.map((r) => [r.name, r.isTerminal]));
  return terminal.get(fromState) === true && terminal.get(toState) === false;
}

export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** "Due on Fri 13 Nov", in the given timezone. */
export function dueDateText(dueDate: Date, timeZone: string): string {
  const day = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  }).format(dueDate);
  return `Due on ${day.replace(",", "")}`;
}

/**
 * Who this notification went to, among them who has WhatsApp alerts on, and
 * whether the organisation lets alerts carry the ticket name.
 */
async function readRecipients(
  tenantId: string,
  notificationId: string,
): Promise<{ userIds: string[]; ticketName: boolean }> {
  return withTenantContext(tenantId, async (tx) => {
    const rows = await tx
      .select({ userId: notificationRecipients.userId })
      .from(notificationRecipients)
      .where(
        and(
          eq(notificationRecipients.notificationId, notificationId),
          eq(notificationRecipients.tenantId, tenantId),
        ),
      );
    return {
      userIds: await getWhatsAppRecipientIds(
        tx,
        tenantId,
        rows.map((r) => r.userId),
      ),
      ticketName: await isWhatsAppTicketNameEnabled(tx, tenantId),
    };
  });
}

export async function processWhatsAppAlert(
  data: WhatsAppAlertJobData,
): Promise<void> {
  const { tenantId, notificationId, instanceId, eventType } = data;

  const alertKey =
    eventType === undefined
      ? undefined
      : WHATSAPP_ALERT_BY_EVENT_TYPE.get(eventType);
  if (alertKey === undefined) return;

  if (!isWhatsAppServerEnabled()) return;

  const active = await validateActiveTenant(tenantId, "WhatsApp alert", {
    notificationId,
  });
  if (!active) return;

  const ticket = await readTicket(tenantId, instanceId);
  if (ticket === null) return;

  if (
    !SEVERITY_ALWAYS_SENT.has(alertKey) &&
    (ticket.severity === null || !ALERT_SEVERITIES.has(ticket.severity))
  ) {
    return;
  }

  if (
    alertKey === "ticket.reopened" &&
    (ticket.workflowId === null ||
      data.fromState === undefined ||
      data.toState === undefined ||
      !(await isReopen(
        tenantId,
        ticket.workflowId,
        data.fromState,
        data.toState,
      )))
  ) {
    return;
  }

  const { userIds, ticketName } = await readRecipients(
    tenantId,
    notificationId,
  );
  if (userIds.length === 0) return;

  const values: Record<string, string> = {
    "ticket.short_id": `#${instanceId.slice(0, 8)}`,
  };
  if (ticketName) values["ticket.name"] = ticket.name;
  const link = await buildRecordLink(tenantId, instanceId);
  if (link !== null) values["ticket.link"] = link.replace(/^\/+/, "");
  if (ticket.severity !== null) {
    values["ticket.severity"] = capitalize(ticket.severity);
  }
  if (ticket.dueDate !== null) {
    values["sla.status"] = dueDateText(
      ticket.dueDate,
      env.NOTIFY_WHATSAPP_SUMMARY_TIMEZONE,
    );
  }

  // Checked here too, so an alert with no template is never queued. Only the
  // mapping is read here (no key): the flush job decrypts when it sends. No
  // saved credentials = WhatsApp unavailable for this organisation.
  const credentials = await withTenantContext(tenantId, (tx) =>
    getWhatsAppCredentialsMetadata(tx, tenantId),
  );
  if (credentials === null) return;
  try {
    resolveWhatsAppTemplate(alertKey, values, credentials.templates);
  } catch (err) {
    if (err instanceof WhatsAppTemplateError) {
      // A config gap, not a delivery failure — retrying can't fix it.
      logger.warn(
        { tenantId, notificationId, alertKey, reason: err.message },
        "WhatsApp alert: not sent — template not configured",
      );
      return;
    }
    throw err;
  }

  for (const userId of userIds) {
    if (
      !(await claimCooldown(
        tenantId,
        instanceId,
        alertKey,
        userId,
        notificationId,
      ))
    ) {
      logger.info(
        {
          tenantId,
          notificationId,
          instanceId,
          alertKey,
          userId,
        },
        "WhatsApp alert: skipped — this person already got this alert for this ticket within the cooldown",
      );
      continue;
    }
    // Sent by whatsapp-alert-flush.ts once this person's collect window ends.
    await queueWhatsAppAlert(tenantId, {
      notificationId,
      alertKey,
      values,
      userId,
      instanceId,
    });
  }
}

export const whatsAppAlertWorker = new Worker<WhatsAppAlertJobData>(
  "notify-whatsapp",
  async (job) => processWhatsAppAlert(job.data),
  { connection },
);

whatsAppAlertWorker.on("failed", (job, err) => {
  logger.error(
    {
      tenantId: job?.data.tenantId,
      notificationId: job?.data.notificationId,
      attempts: job?.attemptsMade,
      err: err.message,
    },
    "WhatsApp alert: failed",
  );
});

export function stopWhatsAppAlertWorker(): Promise<void> {
  return whatsAppAlertWorker.close();
}
