import { randomUUID } from "node:crypto";
import { Worker } from "@platform/telemetry";
import { getRedis } from "@platform/redis";
import { env } from "@platform/config";
import {
  readOutboundNotificationsEnabled,
  withTenantContext,
} from "@platform/db";
import { logger } from "@platform/logger";
import {
  NmsError,
  WhatsAppTemplateError,
  buildNmsIdempotencyKey,
  getWhatsAppSendTarget,
  isWhatsAppServerEnabled,
  loadWhatsAppSender,
  maskPhone,
  resolveWhatsAppTemplate,
  type NmsWhatsAppClient,
  type WhatsAppTemplates,
} from "@platform/notifications";
import { connection, notifyWhatsAppFlushQueue } from "./queues.js";
import { validateActiveTenant } from "./tenant-guard.js";
import {
  WHATSAPP_ALERTS_TTL_SECONDS,
  whatsAppFlushBackoff,
} from "./whatsapp-flush-options.js";
import {
  WhatsAppMembershipUnknownError,
  getWhatsAppMemberIds,
} from "./whatsapp-membership.js";

/**
 * Sends the WhatsApp ticket alerts collected for one person
 * (whatsapp-alert-worker.ts queues them). A new alert opens a short collect
 * window (NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS); when it ends:
 *
 *   fewer than NOTIFY_WHATSAPP_BUNDLE_THRESHOLD alerts → each one on its own,
 *     NOTIFY_WHATSAPP_SEND_GAP_SECONDS apart, so WhatsApp doesn't drop a burst
 *     to one phone;
 *   that many or more (and a "ticket.bundle" template configured) → one
 *     message with the count per alert type.
 *
 * Alerts after the window open a new one, so alerts spread over the day go
 * out one by one, as they happen. With a window of 0 each alert is sent right
 * away and the gap is not guaranteed between separate alerts; nor is it between
 * windows that were retried after an outage.
 *
 * Queued alerts and pending lists hold only the user id, never the phone
 * number (ADR-025 Decisions 4 and 5). The flush reads the user's consent and
 * number at send time, so nothing is sent to someone who withdrew, declined
 * a new policy version, was erased or was removed from the organisation
 * while the alerts were collected, nor for an organisation that turned
 * WhatsApp off or is no longer active. The
 * ticket name is sent only while the organisation's option allows it.
 */

const BUNDLE_ALERT = "ticket.bundle";

// Which bundle line counts which alert.
const BUNDLE_COUNT_BY_ALERT: ReadonlyMap<string, string> = new Map([
  ["ticket.assigned", "bundle.assigned"],
  ["ticket.reopened", "bundle.reopened"],
  ["ticket.sla", "bundle.due"],
  ["ticket.mentioned", "bundle.mentioned"],
]);

// The bundled message lists at most this many ticket IDs, then "and N more".
const BUNDLE_MAX_TICKET_IDS = 10;

/** "#e60c8865, #cfb85121 and 3 more" — the short IDs of the tickets involved. */
export function bundleTicketIds(instanceIds: readonly string[]): string {
  const ids = [...new Set(instanceIds)].map((id) => `#${id.slice(0, 8)}`);
  const shown = ids.slice(0, BUNDLE_MAX_TICKET_IDS).join(", ");
  const more = ids.length - BUNDLE_MAX_TICKET_IDS;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

// Template value that carries the ticket name (free text; ADR-025 OQ-5).
const TICKET_NAME_VALUE = "ticket.name";

/** No phone number here: the flush reads it at send time. */
export interface PendingWhatsAppAlert {
  notificationId: string;
  alertKey: string;
  values: Record<string, string>;
  userId: string;
  instanceId: string;
}

export interface WhatsAppFlushJobData {
  tenantId: string;
  userId: string;
}

function pendingKey(tenantId: string, userId: string): string {
  return `whatsapp-alert:pending:${tenantId}:${userId}`;
}

function windowKey(tenantId: string, userId: string): string {
  return `whatsapp-alert:window:${tenantId}:${userId}`;
}

function flushingKey(jobId: string): string {
  return `whatsapp-alert:flushing:${jobId}`;
}

/**
 * Adds an alert to this person's collect window and makes sure a flush job
 * exists for that window. The window id is shared through Redis, so a retry
 * of the same alert job (or a second worker) finds the same flush job.
 */
export async function queueWhatsAppAlert(
  tenantId: string,
  item: PendingWhatsAppAlert,
): Promise<void> {
  const redis = getRedis();
  const windowSeconds = env.NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS;
  const ttl = windowSeconds + WHATSAPP_ALERTS_TTL_SECONDS;
  const pending = pendingKey(tenantId, item.userId);

  await redis.rpush(pending, JSON.stringify(item));
  await redis.expire(pending, ttl);

  // Unique per window: a finished flush job keeps its id, so a reused id
  // would make BullMQ skip the next window's job.
  const window = windowKey(tenantId, item.userId);
  await redis.set(window, randomUUID(), "EX", ttl, "NX");
  const windowId = (await redis.get(window)) ?? randomUUID();

  // BullMQ ignores an add whose jobId already exists, so every alert of the
  // same window lands on the one flush job.
  await notifyWhatsAppFlushQueue.add(
    "flush",
    { tenantId, userId: item.userId },
    {
      jobId: `flush-${tenantId}-${item.userId}-${windowId}`,
      delay: windowSeconds * 1000,
    },
  );
}

/**
 * Takes this person's pending alerts for this job. Closing the window and
 * moving the list happen together, so an alert arriving at that moment
 * starts a new window instead of being left behind. A retry finds the list
 * it already took under the job's own key.
 */
async function takePending(
  tenantId: string,
  userId: string,
  jobId: string,
): Promise<PendingWhatsAppAlert[]> {
  const redis = getRedis();
  const taken = flushingKey(jobId);
  if ((await redis.exists(taken)) === 0) {
    const results = await redis
      .multi()
      .del(windowKey(tenantId, userId))
      .rename(pendingKey(tenantId, userId), taken)
      .exec();
    const renameError = results?.[1]?.[0];
    // No pending list: an earlier flush already took these alerts.
    if (renameError) return [];
    await redis.expire(taken, WHATSAPP_ALERTS_TTL_SECONDS);
  }

  const raw = await redis.lrange(taken, 0, -1);
  // The same alert can be queued twice when its job is retried.
  const seen = new Set<string>();
  const items: PendingWhatsAppAlert[] = [];
  for (const entry of raw) {
    try {
      const parsed = JSON.parse(entry) as PendingWhatsAppAlert;
      const key = `${parsed.notificationId}:${parsed.userId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // Only the known fields, so nothing else an older entry carried is used.
      items.push({
        notificationId: parsed.notificationId,
        alertKey: parsed.alertKey,
        values: parsed.values,
        userId: parsed.userId,
        instanceId: parsed.instanceId,
      });
    } catch {
      logger.warn(
        { tenantId, userId },
        "WhatsApp alert: unreadable queued alert dropped",
      );
    }
  }
  return items;
}

/** One send; throws only when a retry can help. */
async function send(
  client: NmsWhatsAppClient,
  templates: WhatsAppTemplates,
  context: Record<string, unknown>,
  alertKey: string,
  values: Record<string, string>,
  phone: string,
  idempotencyKey: string,
): Promise<boolean> {
  let template;
  try {
    template = resolveWhatsAppTemplate(alertKey, values, templates);
  } catch (err) {
    if (err instanceof WhatsAppTemplateError) {
      // A config gap, not a delivery failure — retrying can't fix it.
      logger.warn(
        { ...context, alertKey, reason: err.message },
        "WhatsApp alert: not sent — template not configured",
      );
      return false;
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
      idempotencyKey,
    });
    logger.info(
      {
        ...context,
        alertKey,
        taskId: result.taskId,
        duplicate: result.duplicate,
        phone: maskPhone(phone),
      },
      "WhatsApp alert: accepted by NMS",
    );
    return true;
  } catch (err) {
    if (err instanceof NmsError && !err.retryable) {
      logger.warn(
        { ...context, alertKey, code: err.code, phone: maskPhone(phone) },
        "WhatsApp alert: NMS refused it — not retrying",
      );
      return false;
    }
    throw err;
  }
}

function withoutTicketName(
  values: Record<string, string>,
): Record<string, string> {
  const copy = { ...values };
  delete copy[TICKET_NAME_VALUE];
  return copy;
}

/** How long NMS asked to wait, 0 when the error does not say. */
function retryAfterOf(err: unknown): number {
  return err instanceof NmsError ? (err.retryAfterMs ?? 0) : 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function flushWhatsAppAlerts(
  data: WhatsAppFlushJobData,
  jobId: string,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<void> {
  const { tenantId, userId } = data;
  if (!isWhatsAppServerEnabled()) return;

  const items = await takePending(tenantId, userId, jobId);
  if (items.length === 0) {
    await getRedis().del(flushingKey(jobId));
    return;
  }

  // The outbound kill switch is checked when queueing, and again here: alerts
  // already collected, or retrying, must not go out once an operator turned
  // outbound notifications off. A failed lookup throws, so the retry finds
  // these alerts under the job's key instead of losing them.
  if (!(await readOutboundNotificationsEnabled())) {
    logger.info(
      { tenantId, userId, jobId, alerts: items.length },
      "WhatsApp alert: dropped — outbound notifications are off",
    );
    await getRedis().del(flushingKey(jobId));
    return;
  }

  // Read at send time, not when queued: the organisation may have been
  // deactivated or turned WhatsApp off, and the user may have withdrawn,
  // declined a new policy version or been erased since. Then drop them.
  const target = (await validateActiveTenant(tenantId, "WhatsApp alert flush", {
    jobId,
  }))
    ? await withTenantContext(tenantId, (tx) =>
        getWhatsAppSendTarget(tx, tenantId, userId),
      )
    : null;
  const phone = target?.phone ?? null;
  if (target === null || phone === null) {
    logger.info(
      { tenantId, userId, jobId, alerts: items.length },
      "WhatsApp alert: dropped — no consent, WhatsApp off or tenant inactive at send time",
    );
    await getRedis().del(flushingKey(jobId));
    return;
  }
  // Someone removed from the organisation gets nothing until added back
  // (owner decision 2026-12-10). Unknown (Zitadel unreachable) = retry: the
  // job keeps its taken list, so nothing is sent unchecked, and nothing is
  // lost unless the outage outlasts every retry (whatsapp-flush-options.ts).
  const members = await getWhatsAppMemberIds(tenantId);
  if (members === null) throw new WhatsAppMembershipUnknownError();
  if (!members.has(userId)) {
    logger.info(
      { tenantId, userId, jobId, alerts: items.length },
      "WhatsApp alert: dropped — user is no longer in the organisation",
    );
    await getRedis().del(flushingKey(jobId));
    return;
  }
  const valuesFor = (values: Record<string, string>): Record<string, string> =>
    target.ticketName ? values : withoutTicketName(values);

  // The organisation's own NMS key and template mapping (ADR-025 Decision 6).
  // No saved credentials = WhatsApp unavailable for it: drop what was queued.
  const sender = await loadWhatsAppSender(tenantId);
  if (sender === null) {
    await getRedis().del(flushingKey(jobId));
    return;
  }
  const { client, templates } = sender;
  if (
    items.length >= env.NOTIFY_WHATSAPP_BUNDLE_THRESHOLD &&
    templates[BUNDLE_ALERT] !== undefined
  ) {
    const instanceIds = items.map((item) => item.instanceId);
    const values: Record<string, string> = {
      "bundle.total": String(items.length),
      "bundle.ticket_count": String(new Set(instanceIds).size),
      "bundle.ticket_ids": bundleTicketIds(instanceIds),
    };
    for (const field of BUNDLE_COUNT_BY_ALERT.values()) values[field] = "0";
    for (const item of items) {
      const field = BUNDLE_COUNT_BY_ALERT.get(item.alertKey);
      if (field !== undefined)
        values[field] = String(Number(values[field]) + 1);
    }
    await send(
      client,
      templates,
      { tenantId, userId, jobId, alerts: items.length },
      BUNDLE_ALERT,
      values,
      phone,
      buildNmsIdempotencyKey(`bundle:${tenantId}:${userId}:${jobId}`, phone),
    );
    await getRedis().del(flushingKey(jobId));
    return;
  }

  const gapMs = env.NOTIFY_WHATSAPP_SEND_GAP_SECONDS * 1000;
  let retryable: unknown = null;
  let sentAny = false;
  for (const item of items) {
    if (sentAny && gapMs > 0) await wait(gapMs);
    try {
      const sent = await send(
        client,
        templates,
        {
          tenantId,
          userId,
          jobId,
          notificationId: item.notificationId,
          instanceId: item.instanceId,
        },
        item.alertKey,
        valuesFor(item.values),
        phone,
        buildNmsIdempotencyKey(item.notificationId, phone),
      );
      if (sent) sentAny = true;
    } catch (err) {
      // Keep going for the others; rethrow after so BullMQ retries. The
      // idempotency key stops anything already sent from going twice. Of
      // several errors, keep the one that asks for the longest wait.
      if (retryable === null || retryAfterOf(err) > retryAfterOf(retryable)) {
        retryable = err;
      }
      sentAny = true;
    }
  }
  if (retryable !== null) throw retryable;
  await getRedis().del(flushingKey(jobId));
}

// Several people's windows flush at once; each job waits only between its
// own person's messages.
const FLUSH_CONCURRENCY = 10;

export const whatsAppFlushWorker = new Worker<WhatsAppFlushJobData>(
  "notify-whatsapp-flush",
  async (job) => flushWhatsAppAlerts(job.data, job.id ?? job.name),
  {
    connection,
    concurrency: FLUSH_CONCURRENCY,
    settings: {
      backoffStrategy: (attemptsMade, _type, err) =>
        whatsAppFlushBackoff(attemptsMade, retryAfterOf(err)),
    },
  },
);

whatsAppFlushWorker.on("failed", (job, err) => {
  logger.error(
    {
      tenantId: job?.data.tenantId,
      userId: job?.data.userId,
      attempts: job?.attemptsMade,
      err: err.message,
    },
    "WhatsApp alert flush: failed",
  );
});

export function stopWhatsAppFlushWorker(): Promise<void> {
  return whatsAppFlushWorker.close();
}
