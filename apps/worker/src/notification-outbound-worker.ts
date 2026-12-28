import { Worker } from "@platform/telemetry";
import type { Job } from "bullmq";
import { eq, and, ne } from "drizzle-orm";
import {
  withTenantContext,
  notifications,
  notificationRecipients,
  outboxEvents,
  registeredServices,
} from "@platform/db";
import { getUserById } from "@platform/auth";
import { sendNovuEmail } from "@platform/notifications";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import { z } from "zod";
import { connection } from "./queues.js";
import { getNotificationOutboundToken } from "./notification-outbound-auth.js";
import { validateActiveTenant } from "./tenant-guard.js";

const LOOKUP_CONCURRENCY = 5;

interface OutboundJobData {
  notificationId: string;
  tenantId: string;
  /** A service key's expiry notice (#1473, Q-A2): also e-mail this registered service's contact_email. */
  serviceId?: string;
  /** The service key's expiry (ISO 8601), for the contact's own wording. */
  expiresAt?: string;
}

type OutboundRecipient = { userId: string; email: string | null };

/** A service's contact and status, read as the tenant and filtered by it, or undefined if not found. */
export async function readServiceContact(
  tenantId: string,
  serviceId: string,
): Promise<{ name: string; contactEmail: string; status: string } | undefined> {
  const [service] = await withTenantContext(tenantId, (tx) =>
    tx
      .select({
        name: registeredServices.name,
        contactEmail: registeredServices.contactEmail,
        status: registeredServices.status,
      })
      .from(registeredServices)
      .where(
        and(
          eq(registeredServices.tenantId, tenantId),
          eq(registeredServices.id, serviceId),
        ),
      ),
  );
  return service;
}

/**
 * What the service's contact reads. It is an outside mailbox with no account here, so it names the
 * service rather than the key, has no link to the admin UI, and asks for an admin to rotate the key.
 * Angle brackets are removed from the name, as in every other notification body.
 */
export function contactNotice(
  serviceName: string,
  expiresAt: string | undefined,
): { title: string; body: string } {
  const name = serviceName.replace(/[<>]/g, "");
  const date = expiresAt ? new Date(expiresAt) : null;
  const when =
    date && !Number.isNaN(date.getTime())
      ? `on ${date.toISOString().slice(0, 10)} (UTC)`
      : "soon";
  return {
    title: "API key expiring",
    body: `The API key used by the service "${name}" expires ${when}. Ask your OpenWind administrator to rotate it before then so the service keeps working.`,
  };
}

// Same rule as serviceContactEmail at mint. User erasure (G-1) overwrites a personal contact with a
// placeholder that is not an address, and that must never be handed to the e-mail service.
const ContactEmailSchema = z.string().trim().email().max(320);

/**
 * Adds a registered service's contact_email as an e-mail-only recipient, `service:<id>` (there is no
 * user behind it, so it never gets an in-app row). Left out when the service is gone or disabled: a
 * switched-off service's outside mailbox is not told, while the key's people still are. Left out too
 * when the address is already one of the resolved recipients', so no address is sent twice, and when
 * the stored value is not an e-mail address (an erased contact): the key's people are still told.
 */
export function addServiceContact(
  recipients: readonly OutboundRecipient[],
  serviceId: string,
  service: { contactEmail: string; status: string } | undefined,
): OutboundRecipient[] {
  const list = [...recipients];
  if (service?.status !== "active") return list;
  const parsed = ContactEmailSchema.safeParse(service.contactEmail);
  if (!parsed.success) return list;
  const email = parsed.data;
  const key = email.toLowerCase();
  if (list.some((r) => r.email?.trim().toLowerCase() === key)) return list;
  list.push({ userId: `service:${serviceId}`, email });
  return list;
}

interface OutboundPayload {
  notificationId: string;
  tenantId: string;
  title: string;
  body: string;
  link: string | null;
  recipients: Array<{ userId: string; email: string | null }>;
  // Per-notification channel flags, decided by trigger type — hardcoded here
  // for now (only email is wired; sms/whatsapp are false until the external
  // service's contract is settled). docs/specs/in-app-notification-hub.md.
  channels: { email: boolean; sms: boolean; whatsapp: boolean };
}

/**
 * notifications.link is stored as an app-relative path (e.g.
 * "/records/ticket-1/abc"), matching what the admin-ui router expects. The
 * outbound service has no notion of our routing base, so it needs the full,
 * clickable URL — resolved against APP_URL (config-driven; same var already
 * used for CORS_ORIGIN) rather than hardcoding a host here.
 */
// notifications.link is always app-relative by construction (every writer in
// this codebase stores a path like "/records/...", never a full URL) — an
// already-absolute link would only reach here from a future writer breaking
// that convention. new URL(link, APP_URL) passes an absolute link through
// unchanged (its own origin wins over the base), which is the right fallback
// if that ever happens, but is not something this function actively guards.
function toAbsoluteLink(link: string | null): string | null {
  if (!link) return null;
  if (!env.APP_URL) {
    logger.warn(
      {},
      "Notification outbound: APP_URL not configured — sending link as a relative path",
    );
    return link;
  }
  return new URL(link, env.APP_URL).toString();
}

/**
 * The single, isolated seam to the externally-owned notification service
 * (contract unresolved as of this feature). Everything upstream — triggers,
 * the in-app notifier, the DB tables — is stable regardless of what this
 * function's internals turn out to need; only this function changes once the
 * real contract is known.
 */
/** "tusharsh@gmail.com" -> "t***@gmail.com": enough to tell which address was used, without
 * logging the address itself. */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.indexOf("@");
  return at > 0 ? `${email[0]}***${email.slice(at)}` : "***";
}

async function dispatchOutbound(payload: OutboundPayload): Promise<void> {
  if (env.NOTIFICATION_PROVIDER === "novu") {
    await sendNovuEmail(payload);
    return;
  }

  if (!env.NOTIFICATION_SERVICE_URL) {
    logger.info(
      { notificationId: payload.notificationId },
      "Notification outbound: no NOTIFICATION_SERVICE_URL configured — treating as a no-op",
    );
    return;
  }

  const token = await getNotificationOutboundToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  } else {
    // Dispatch anyway — a misconfigured/missing key shouldn't silently no-op
    // this call the way NOTIFICATION_SERVICE_URL being unset does. The
    // outbound service will reject an unauthenticated call, and that
    // rejection flows through the exact same retry/system.error path as any
    // other outbound failure — no special-casing needed here.
    logger.warn(
      { notificationId: payload.notificationId },
      "Notification outbound: dispatching without an auth token — NOTIFICATION_ZITADEL_KEY_JSON/NOTIFICATION_ZITADEL_AUDIENCE not configured",
    );
  }

  const res = await fetch(env.NOTIFICATION_SERVICE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    // Without a timeout, a hung external notification service hangs this
    // BullMQ job indefinitely instead of failing and retrying/DLQ-ing.
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    throw new Error(`Outbound service responded ${res.status}`);
  }
}

export const notificationOutboundWorker = new Worker<OutboundJobData>(
  "notify-outbound",
  async (job) => {
    const { notificationId, tenantId, serviceId, expiresAt } = job.data;

    const active = await validateActiveTenant(tenantId, "Outbound dispatch", {
      notificationId,
      jobId: job.id,
    });
    if (!active) return;

    // notifications/notification_recipients both have RLS — this worker's DB
    // connection runs as app_user (no BYPASSRLS), so every query here must go
    // through withTenantContext or rows are simply invisible / writes fail.
    const claimed = await withTenantContext(tenantId, (tx) =>
      // De-dupe (R16): only a terminal "sent" blocks re-processing — the
      // external service must never be called again once a notification has
      // actually been delivered. "attempted" is deliberately NOT a blocking
      // state: it just marks that a delivery attempt is/was in flight, and a
      // BullMQ retry of the very same job (after a failed dispatchOutbound
      // call) must still be allowed to re-claim and actually retry the call.
      // Blocking on "attempted" here previously made every retry silently
      // no-op (return success without calling dispatchOutbound again), which
      // meant a permanently-down outbound service could never accumulate 3
      // real attempts and thus never emitted the system.error it should.
      tx
        .update(notifications)
        .set({ outboundStatus: "attempted" })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.tenantId, tenantId),
            ne(notifications.outboundStatus, "sent"),
          ),
        )
        .returning(),
    );

    if (claimed.length === 0) {
      // No claim means "already sent", or a row this read cannot account for. Only "sent" is
      // done; anything else fails, so BullMQ retries. Automation actions queue this job after
      // their commit (#1695), so for them a missing row means it was since removed.
      const [existing] = await withTenantContext(tenantId, (tx) =>
        tx
          .select({ outboundStatus: notifications.outboundStatus })
          .from(notifications)
          .where(
            and(
              eq(notifications.id, notificationId),
              eq(notifications.tenantId, tenantId),
            ),
          ),
      );
      if (!existing) {
        throw new Error("Notification not found (not committed yet?)");
      }
      if (existing.outboundStatus !== "sent") {
        throw new Error("Notification not claimed (committed just now?)");
      }
      logger.info(
        { notificationId },
        "Notification outbound: already sent — skipping",
      );
      return;
    }

    const notification = claimed[0];
    if (!notification) return;

    const recipientRows = await withTenantContext(tenantId, (tx) =>
      tx
        .select({ userId: notificationRecipients.userId })
        .from(notificationRecipients)
        .where(
          and(
            eq(notificationRecipients.notificationId, notificationId),
            eq(notificationRecipients.tenantId, tenantId),
          ),
        ),
    );

    // Fresh from Zitadel, not the 5-minute user cache: an address changed moments ago must be
    // used right away. getUserById falls back to the cached value if Zitadel is unreachable.
    // A bounded number at a time: a notification with many recipients must not fire one
    // uncached Zitadel lookup per recipient at once (a 429 falls back to the cached profile).
    const recipients: OutboundRecipient[] = [];
    for (let i = 0; i < recipientRows.length; i += LOOKUP_CONCURRENCY) {
      const batch = recipientRows.slice(i, i + LOOKUP_CONCURRENCY);
      recipients.push(
        ...(await Promise.all(
          batch.map(async (r) => {
            const user = await getUserById(r.userId, { fresh: true });
            return { userId: r.userId, email: user?.email ?? null };
          }),
        )),
      );
    }
    logger.info(
      {
        tenantId,
        notificationId,
        recipients: recipients.map((r) => ({
          userId: r.userId,
          email: maskEmail(r.email),
        })),
      },
      "Notification outbound: dispatching",
    );

    await dispatchOutbound({
      notificationId,
      tenantId,
      title: notification.title,
      body: notification.body,
      link: toAbsoluteLink(notification.link),
      recipients,
      channels: { email: true, sms: false, whatsapp: false },
    });

    await withTenantContext(tenantId, (tx) =>
      tx
        .update(notifications)
        .set({ outboundStatus: "sent" })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.tenantId, tenantId),
          ),
        ),
    );

    // A service key's contact (#1473, Q-A2) is sent separately, after the people's e-mail has gone
    // and been marked sent: its recipient is not a user, and the outbound contract is unsettled, so a
    // rejection or a failed lookup here must never cost the creator or admins their copy. Best-effort,
    // with no retry (a retry would resend to the people). Read at send time, so an edited contact or
    // a disable since the notice was written counts.
    if (serviceId) {
      let contactEmail: string | null = null;
      try {
        const service = await readServiceContact(tenantId, serviceId);
        const contact = addServiceContact(recipients, serviceId, service).slice(
          recipients.length,
        );
        if (service && contact[0]) {
          contactEmail = contact[0].email;
          await dispatchOutbound({
            notificationId,
            tenantId,
            ...contactNotice(service.name, expiresAt),
            link: null,
            recipients: contact,
            channels: { email: true, sms: false, whatsapp: false },
          });
          logger.info(
            {
              tenantId,
              notificationId,
              serviceId,
              email: maskEmail(contactEmail),
            },
            "Notification outbound: service contact e-mailed",
          );
        }
      } catch (err) {
        // Only the message, with the contact's address masked, in case a provider error echoes it.
        const message = err instanceof Error ? err.message : String(err);
        logger.error(
          {
            error: contactEmail
              ? message
                  .split(contactEmail)
                  .join(maskEmail(contactEmail) ?? "***")
              : message,
            tenantId,
            notificationId,
            serviceId,
          },
          "Notification outbound: service contact e-mail failed; the key's people were told",
        );
      }
    }
  },
  { connection },
);

async function handleFailedJob(
  job: Job<OutboundJobData> | undefined,
  err: Error,
): Promise<void> {
  if (!job) return;
  const exhausted = job.attemptsMade >= (job.opts.attempts ?? 1);
  if (!exhausted) return;

  const { notificationId, tenantId } = job.data;

  try {
    const [failedNotification] = await withTenantContext(tenantId, (tx) =>
      tx
        .update(notifications)
        .set({ outboundStatus: "failed" })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.tenantId, tenantId),
          ),
        )
        .returning({ type: notifications.type }),
    );

    // The row is not there, so there is nothing to deliver.
    if (!failedNotification) {
      logger.warn(
        { notificationId },
        "Notification outbound: notification not found after the last attempt — not sent",
      );
      return;
    }

    // A system.error notification's own outbound handoff can fail too (the
    // external service being down affects every notification alike) — never
    // re-emit system.error for that, or a downed outbound service cascades
    // into an unbounded system.error -> outbound-fails -> system.error loop.
    if (failedNotification.type === "system.error") {
      logger.warn(
        { notificationId },
        "Notification outbound: system.error's own outbound handoff failed — not re-reporting to avoid a feedback loop",
      );
      return;
    }

    // R14: a permanently failed handoff is never silently dropped — it
    // surfaces as a system.error event, which flows through the exact same
    // notification hub (recipients = tenant admins) rather than a separate
    // failure-reporting path. This write is single-tenant (we already have
    // `tenantId` from job.data), so it goes through withTenantContext like
    // every other tenant-scoped write — NOT setOutboxSweeperRole, which is
    // reserved for the cross-tenant *sweep* queries in outbox-poller.ts etc.
    // (0006_remove_internal_table_rls.sql disabled RLS here, but 0050
    // re-enabled it with a tenant_id::uuid WITH CHECK — a plain db.insert()
    // with no tenant context hits that check with an unset GUC and fails
    // with `invalid input syntax for type uuid`, silently losing the very
    // failure report this code exists to never drop.)
    await withTenantContext(tenantId, (tx) =>
      tx.insert(outboxEvents).values({
        tenantId,
        eventType: "system.error",
        version: 1,
        payload: {
          eventType: "system.error",
          version: 1,
          tenantId,
          context: { notificationId },
          reason: `Outbound handoff failed after ${job.attemptsMade} attempts: ${err.message}`,
        },
      }),
    );
  } catch (dlqErr) {
    logger.error(
      { notificationId, dlqErr },
      "Notification outbound: failed to record permanent failure",
    );
  }
}

notificationOutboundWorker.on("failed", (job, err) => {
  void handleFailedJob(job, err);
});

export function stopNotificationOutboundWorker(): Promise<void> {
  return notificationOutboundWorker.close();
}
