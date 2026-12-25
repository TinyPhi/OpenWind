/**
 * API key expiry notices -- issue #1254, ADR-012 Decision #10 and OQ-1.
 *
 * A partner integration breaks the moment its key expires, and nothing told anyone. This sweep sends
 * the key's creator one in-app notification and the usual e-mail at 14 days and again at 3 days
 * before expiry. If the creator is no longer an admin of the tenant (they left, or were demoted), the
 * tenant's current admins are told instead, because only an admin can rotate the key; when the admin
 * list cannot be read, the creator is told, as before (#1311).
 *
 * Reads happen tenant by tenant inside an ordinary RLS-scoped transaction: the active tenants are
 * listed once, then each tenant's keys are read as that tenant, so no cross-tenant database role is
 * needed. The marker api_keys.expiry_notice_days holds the tightest threshold already sent and is
 * claimed with a conditional UPDATE in the same transaction that writes the notification, so two
 * worker instances cannot both send it, and a failed write rolls the claim back so the next run
 * tries again. A key's expires_at can only be shortened after creation (rotation sets the old key's
 * expiry to the end of the overlap window), never extended, so one marker column is enough: it only
 * ever has to move towards a tighter threshold.
 *
 * A service key (#1473, Q-A2) has no person behind it, so its registered service's contact_email is
 * e-mailed too. The in-app notice still goes to the people above; the outbound job carries the key's
 * serviceId, and the outbound worker reads the contact when it sends (see addServiceContact there).
 *
 * Skipped on purpose: revoked and already expired keys, a key whose replacement is live (the rotate
 * route already told its owner), and a key with no recorded creator (minted before migration 0053).
 */

import { and, eq, gt, isNotNull, isNull, lte, sql } from "drizzle-orm";
import {
  db,
  withTenantContext,
  apiKeys,
  tenants,
  notifications,
  notificationRecipients,
  isOutboundNotificationsEnabled,
} from "@platform/db";
import { isTenantTrialActive, listUserIdsWithRole } from "@platform/auth";
import { logger } from "@platform/logger";
import { getRedis, NOTIFICATION_PUSH_CHANNEL } from "@platform/redis";
import { notifyOutboundQueue } from "./queues.js";

// Log fields say keyRowId, not apiKeyId: it is a row id, and CodeQL treats an "apiKey" name as a secret.
const WORKER_NAME = "api-key-expiry";
const NOTICE_TYPE = "api_key.expiring";
const NOTICE_LINK = "/api-keys";
const DAY_MS = 24 * 60 * 60 * 1000;
const TICK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** When the creator is gone, the notice goes to the current admins; a very large admin team is capped. */
const MAX_FALLBACK_RECIPIENTS = 10;

/** Largest first. The notice for a key is the tightest threshold it has crossed. */
export const NOTICE_THRESHOLD_DAYS = [14, 3] as const;
const LEAD_MS = NOTICE_THRESHOLD_DAYS[0] * DAY_MS;

/**
 * The threshold a key should be notified for now, or null if none is due. `sentDays` is the marker:
 * a threshold is never sent twice, and a looser one is never sent after a tighter one.
 */
export function pickNoticeDays(
  expiresAt: Date,
  now: Date,
  sentDays: number | null,
): number | null {
  const msLeft = expiresAt.getTime() - now.getTime();
  if (msLeft <= 0) return null;
  const crossed = NOTICE_THRESHOLD_DAYS.filter((d) => msLeft <= d * DAY_MS);
  if (crossed.length === 0) return null;
  const tightest = Math.min(...crossed);
  if (sentDays !== null && sentDays <= tightest) return null;
  return tightest;
}

// Same rule as notification-templates.ts: names and identifiers only, with angle brackets removed.
function plain(value: string): string {
  return value.replace(/[<>]/g, "");
}

function noticeBody(name: string, expiresAt: Date, now: Date): string {
  const daysLeft = Math.max(
    1,
    Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS),
  );
  const unit = daysLeft === 1 ? "day" : "days";
  const date = expiresAt.toISOString().slice(0, 10);
  return `The API key "${plain(name)}" expires in ${daysLeft} ${unit}, on ${date} (UTC). Rotate it before then so the integrations that use it keep working.`;
}

export type Candidate = {
  id: string;
  name: string;
  createdBy: string;
  expiresAt: Date;
  expiryNoticeDays: number | null;
  /** Set for a service key: the outbound e-mail also goes to the service's contact_email. */
  serviceId?: string | null;
};

/** The outbound job for a notice. A person key's job is exactly what it was before #1473. */
export function outboundJobData(
  notificationId: string,
  tenantId: string,
  serviceId: string | null | undefined,
  expiresAt?: Date,
): {
  notificationId: string;
  tenantId: string;
  serviceId?: string;
  expiresAt?: string;
} {
  if (!serviceId) return { notificationId, tenantId };
  return expiresAt
    ? {
        notificationId,
        tenantId,
        serviceId,
        expiresAt: expiresAt.toISOString(),
      }
    : { notificationId, tenantId, serviceId };
}

/**
 * Who should hear about this key. The creator, if they are still an admin of the tenant; otherwise
 * the tenant's current admins, because only an admin can rotate a key. When the admin list is
 * unavailable or empty (no org to ask, the identity provider is unreachable) nothing can be checked,
 * so the creator is told, which is what the sweep did before this check existed.
 */
export function chooseRecipients(
  creator: string,
  admins: ReadonlySet<string>,
): string[] {
  if (admins.size === 0 || admins.has(creator)) return [creator];
  return [...admins].sort().slice(0, MAX_FALLBACK_RECIPIENTS);
}

async function sendNoticesForTenant(
  tenantId: string,
  orgId: string | null,
  now: Date,
): Promise<{ sent: number; failed: number }> {
  // Asked once per tenant per run, and only when a notice is actually due.
  let adminsPending: Promise<Set<string>> | null = null;
  const admins = (): Promise<Set<string>> => {
    if (orgId === null) return Promise.resolve(new Set<string>());
    adminsPending ??= listUserIdsWithRole(orgId, "admin").catch(
      (err: unknown) => {
        logger.warn(
          { err, tenantId },
          "api-key-expiry: could not list the tenant's admins; notifying the key's creator",
        );
        return new Set<string>();
      },
    );
    return adminsPending;
  };

  const horizon = new Date(now.getTime() + LEAD_MS);
  const rows = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        createdBy: apiKeys.createdBy,
        expiresAt: apiKeys.expiresAt,
        expiryNoticeDays: apiKeys.expiryNoticeDays,
        serviceId: apiKeys.serviceId,
      })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.tenantId, tenantId),
          isNull(apiKeys.revokedAt),
          isNotNull(apiKeys.expiresAt),
          gt(apiKeys.expiresAt, now),
          lte(apiKeys.expiresAt, horizon),
          // A key whose replacement is live is already being handed over (the rotate route told its
          // owner), so it needs no reminder.
          sql`NOT EXISTS (
            SELECT 1 FROM api_keys successor
            WHERE successor.tenant_id = ${tenantId}
              AND successor.rotated_from = ${apiKeys.id}
              AND successor.revoked_at IS NULL
              AND (successor.expires_at IS NULL OR successor.expires_at > ${now.toISOString()}::timestamptz)
          )`,
        ),
      ),
  );

  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    if (!row.expiresAt) continue;
    if (!row.createdBy) {
      logger.warn(
        { tenantId, keyRowId: row.id },
        "api-key-expiry: key has no recorded creator -- no one to notify",
      );
      continue;
    }
    const candidate: Candidate = {
      id: row.id,
      name: row.name,
      createdBy: row.createdBy,
      expiresAt: row.expiresAt,
      expiryNoticeDays: row.expiryNoticeDays,
      serviceId: row.serviceId,
    };
    const days = pickNoticeDays(
      candidate.expiresAt,
      now,
      candidate.expiryNoticeDays,
    );
    if (days === null) continue;
    try {
      const recipients = chooseRecipients(candidate.createdBy, await admins());
      if (await sendOneNotice(tenantId, candidate, days, now, recipients))
        sent++;
    } catch (err) {
      failed++;
      logger.error(
        { err, tenantId, keyRowId: candidate.id },
        "api-key-expiry: notice failed, will retry on the next run",
      );
    }
  }
  return { sent, failed };
}

/** Exported so a test can replay a stale read: the claim, not the read, is what stops a second send. */
export async function sendOneNotice(
  tenantId: string,
  key: Candidate,
  days: number,
  now: Date,
  recipients: readonly string[] = [key.createdBy],
): Promise<boolean> {
  const title = "API key expiring";
  const body = noticeBody(key.name, key.expiresAt, now);

  // The claim and the notification commit together: if the notification cannot be written the claim
  // rolls back too, so the next run tries again instead of silently losing the notice. The claim is
  // conditional, so a second worker instance (or a retry after commit) finds nothing to claim.
  const created = await withTenantContext(tenantId, async (tx) => {
    const claimed = await tx
      .update(apiKeys)
      .set({ expiryNoticeDays: days })
      .where(
        and(
          eq(apiKeys.id, key.id),
          eq(apiKeys.tenantId, tenantId),
          isNull(apiKeys.revokedAt),
          sql`(${apiKeys.expiryNoticeDays} IS NULL OR ${apiKeys.expiryNoticeDays} > ${days})`,
        ),
      )
      .returning({ id: apiKeys.id });
    if (claimed.length === 0) return null;
    const [notification] = await tx
      .insert(notifications)
      .values({ tenantId, type: NOTICE_TYPE, title, body, link: NOTICE_LINK })
      .returning({ id: notifications.id, createdAt: notifications.createdAt });
    if (!notification) throw new Error("notifications insert returned no row");
    await tx.insert(notificationRecipients).values(
      recipients.map((userId) => ({
        notificationId: notification.id,
        tenantId,
        userId,
      })),
    );
    return notification;
  });
  if (!created) return false;

  // After commit and best-effort, like every other notification producer.
  for (const userId of recipients) {
    await getRedis()
      .publish(
        NOTIFICATION_PUSH_CHANNEL,
        JSON.stringify({
          tenantId,
          userId,
          notification: {
            id: created.id,
            type: NOTICE_TYPE,
            title,
            body,
            link: NOTICE_LINK,
            createdAt: created.createdAt.toISOString(),
          },
        }),
      )
      .catch((err: unknown) => {
        logger.warn(
          { err, tenantId, notificationId: created.id },
          "api-key-expiry: failed to publish live push",
        );
      });
  }
  if (await isOutboundNotificationsEnabled()) {
    await notifyOutboundQueue
      .add(
        "dispatch",
        outboundJobData(created.id, tenantId, key.serviceId, key.expiresAt),
        {
          jobId: created.id,
        },
      )
      .catch((err: unknown) => {
        logger.error(
          { err, tenantId, notificationId: created.id },
          "api-key-expiry: failed to enqueue the outbound email",
        );
      });
  }
  logger.info(
    {
      tenantId,
      keyRowId: key.id,
      thresholdDays: days,
      recipients: recipients.length,
      serviceKey: Boolean(key.serviceId),
    },
    "api-key-expiry: notice sent",
  );
  return true;
}

export async function expiryTick(now: Date = new Date()): Promise<void> {
  try {
    const activeTenants = await db
      .select({
        id: tenants.id,
        orgId: tenants.zitadelOrgId,
        trialEndsAt: tenants.trialEndsAt,
      })
      .from(tenants)
      .where(eq(tenants.status, "active"));
    // An expired sandbox trial stops background jobs, checked fresh every tick.
    const eligible = activeTenants.filter((tenant) =>
      isTenantTrialActive(tenant.trialEndsAt?.getTime() ?? null),
    );

    let noticesSent = 0;
    let failed = 0;
    for (const tenant of eligible) {
      try {
        const result = await sendNoticesForTenant(tenant.id, tenant.orgId, now);
        noticesSent += result.sent;
        failed += result.failed;
      } catch (err) {
        failed++;
        logger.error(
          { err, tenantId: tenant.id },
          "api-key-expiry: tenant pass failed",
        );
      }
    }
    logger.info(
      { tenants: eligible.length, noticesSent, failed },
      "api-key-expiry tick complete",
    );
  } catch (err) {
    logger.error({ err }, "api-key-expiry tick failed");
  }
}

let pollTimer: ReturnType<typeof setInterval> | null = null;
let activeTick: Promise<void> | null = null;

export function startApiKeyExpiryWorker(
  intervalMs: number = TICK_INTERVAL_MS,
): void {
  if (pollTimer) return;
  const run = (): void => {
    if (activeTick) return; // previous tick still running
    activeTick = expiryTick().finally(() => {
      activeTick = null;
    });
  };
  run();
  pollTimer = setInterval(run, intervalMs);
  logger.info(
    { intervalMs, worker: WORKER_NAME },
    "API key expiry worker started",
  );
}

export async function stopApiKeyExpiryWorker(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (activeTick) {
    await activeTick;
    activeTick = null;
  }
  logger.info({ worker: WORKER_NAME }, "API key expiry worker stopped");
}
