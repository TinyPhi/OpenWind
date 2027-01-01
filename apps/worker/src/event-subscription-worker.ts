/**
 * event-subscription-worker.ts
 *
 * BullMQ consumer for the `event-subscription` queue (ADR-010 Decision 3,
 * #1237, docs/specs/event-subscriptions.md).
 *
 * Security & privacy invariants:
 *  - Job data carries only IDs (never a copy of `data`) so user erasure between
 *    retries is reflected on the next attempt (R8, R9).
 *  - Every attempt re-checks: tenant active, platform-wide switch
 *    (`EVENT_SUBSCRIPTIONS_ENABLED`), subscription status (`active` only,
 *    fail-closed on missing row), registered service active + C1 reachability
 *    (when `registeredServiceId` is set), per-subscription send rate limit,
 *    `outbound_data_register_entries` active coverage, and SSRF via
 *    `assertEgressAllowed(url, { extraBlockedCidrs: env.SSRF_BLOCK_CIDRS })`.
 *  - Connection is pinned to the validated IP via a custom `https.Agent` lookup
 *    callback with SNI/cert verification against the original hostname (R10).
 *  - Redirects are never followed (3xx is treated as a failed non-2xx attempt).
 *  - Secrets are decrypted per-attempt via `@platform/secrets` and signed with
 *    `signEventSubscriptionRequest` (dual-`v1` during 24h rotation window).
 *  - Exhausted deliveries never write to `dead_letter_events` (R8); if no
 *    successful delivery occurred in the last 24h, the subscription is
 *    auto-paused and tenant admins are notified once.
 */

import * as https from "node:https";
import { DelayedError, UnrecoverableError, type Job } from "bullmq";
import { and, eq, gte, isNull } from "drizzle-orm";
import {
  withTenantContext,
  eventSubscriptions,
  eventSubscriptionDeliveries,
  eventSubscriptionAttempts,
  registeredServices,
  entityInstances,
  outboundDataRegisterEntries,
  outboundDataRegisterNotices,
  OUTBOUND_PAYLOAD_FIELD_CATEGORIES,
  notifications,
  notificationRecipients,
  tenants,
  type EventSubscriptionErrorCategory,
} from "@platform/db";
import { listUserIdsWithRole } from "@platform/auth";
import {
  assertEgressAllowed,
  buildEventSubscriptionEnvelope,
  signEventSubscriptionRequest,
  EVENT_SUBSCRIPTION_USER_AGENT,
  MAX_EVENT_SUBSCRIPTION_ENVELOPE_BYTES,
} from "@platform/connector-sdk";
import { decryptCredential } from "@platform/secrets";
import { checkRateLimit } from "@platform/redis";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import { Worker, outboundDeliveryAttemptsTotal } from "@platform/telemetry";
import { connection, eventSubscriptionQueue } from "./queues.js";
import { validateActiveTenant } from "./tenant-guard.js";

const QUEUE_NAME = "event-subscription";
const DELIVERY_TIMEOUT_MS = 15_000;
const MAX_ERROR_LENGTH = 500;
const RATE_LIMIT_POSTPONE_MS = 5_000;
const AUTO_PAUSE_LOOKBACK_MS = 24 * 60 * 60 * 1000;

export interface EventSubscriptionJobData {
  tenantId: string;
  deliveryRowId: string;
  subscriptionId: string;
  deliveryId: string;
}

export async function enqueueEventSubscriptionDelivery(
  data: EventSubscriptionJobData,
): Promise<void> {
  await eventSubscriptionQueue.add(QUEUE_NAME, data, {
    jobId: data.deliveryRowId,
  });
}

function truncateError(msg: string): string {
  return msg.length <= MAX_ERROR_LENGTH
    ? msg
    : msg.slice(0, MAX_ERROR_LENGTH - 3) + "...";
}

function classifyError(err: unknown): {
  category: EventSubscriptionErrorCategory;
  httpStatus: number | null;
  message: string;
} {
  if (err instanceof DeliveryHttpError) {
    return {
      category: "http_status",
      httpStatus: err.statusCode,
      message: truncateError(err.message),
    };
  }
  if (err instanceof DeliveryTimeoutError) {
    return {
      category: "timeout",
      httpStatus: null,
      message: truncateError(err.message),
    };
  }
  if (err instanceof DeliveryEgressError) {
    return {
      category: "egress_blocked",
      httpStatus: null,
      message: truncateError(err.message),
    };
  }
  if (err instanceof DeliveryTlsError) {
    return {
      category: "tls",
      httpStatus: null,
      message: truncateError(err.message),
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (
    msg.includes("CERT_") ||
    msg.includes("TLS") ||
    msg.includes("SSL") ||
    msg.includes("ERR_TLS")
  ) {
    return { category: "tls", httpStatus: null, message: truncateError(msg) };
  }
  return {
    category: "network",
    httpStatus: null,
    message: truncateError(msg),
  };
}

class DeliveryHttpError extends Error {
  constructor(public readonly statusCode: number) {
    super(`Received non-2xx HTTP status ${statusCode}`);
  }
}

class DeliveryTimeoutError extends Error {
  constructor() {
    super(`Delivery timed out after ${DELIVERY_TIMEOUT_MS}ms`);
  }
}

class DeliveryEgressError extends Error {}
class DeliveryTlsError extends Error {}
class DeliveryPermanentError extends Error {}

async function deliverPinnedHttps(
  targetUrl: string,
  headers: Record<string, string>,
  rawBody: string,
  validatedIp: string,
): Promise<number> {
  const family = validatedIp.includes(":") ? 6 : 4;
  const lookupFn = (
    _hostname: string,
    opts: { all?: boolean },
    callback: (
      err: Error | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void,
  ): void => {
    if (opts.all) {
      callback(null, [{ address: validatedIp, family }]);
    } else {
      callback(null, validatedIp, family);
    }
  };
  const agent = new https.Agent({ lookup: lookupFn as never });

  return new Promise<number>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      fn();
    };

    const parsedUrl = new URL(targetUrl);
    const req = https.request(
      {
        method: "POST",
        hostname: parsedUrl.hostname,
        port: parsedUrl.port ? Number(parsedUrl.port) : 443,
        path: parsedUrl.pathname + parsedUrl.search,
        servername: parsedUrl.hostname,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": EVENT_SUBSCRIPTION_USER_AGENT,
          "Content-Length": Buffer.byteLength(rawBody),
          ...headers,
        },
        agent,
        timeout: DELIVERY_TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        res.destroy();
        if (status < 200 || status >= 300) {
          finish(() => reject(new DeliveryHttpError(status)));
          return;
        }
        finish(() => resolve(status));
      },
    );

    const deadlineTimer = setTimeout(() => {
      req.destroy();
      finish(() => reject(new DeliveryTimeoutError()));
    }, DELIVERY_TIMEOUT_MS);

    req.on("timeout", () => {
      req.destroy();
      finish(() => reject(new DeliveryTimeoutError()));
    });
    req.on("error", (err) => {
      const code = (err as { code?: string }).code ?? "";
      if (
        code.startsWith("ERR_TLS") ||
        code.includes("CERT") ||
        code.includes("SSL")
      ) {
        finish(() => reject(new DeliveryTlsError(err.message)));
        return;
      }
      finish(() => reject(new Error(`Network error: ${err.message}`)));
    });
    req.write(rawBody);
    req.end();
  });
}

function scrubUncoveredPersonalData(
  eventType: string,
  data: Record<string, unknown>,
  coveredCategories: ReadonlySet<string>,
): { payload: Record<string, unknown>; withheldCategories: string[] } {
  const fieldCategories = OUTBOUND_PAYLOAD_FIELD_CATEGORIES[eventType];
  if (!fieldCategories) {
    throw new DeliveryPermanentError(
      `Event type "${eventType}" has no outbound personal-data field mapping`,
    );
  }

  const withheld = new Set<string>();
  const cloned = structuredClone(data);
  const eventObj =
    typeof cloned["event"] === "object" && cloned["event"] !== null
      ? (cloned["event"] as Record<string, unknown>)
      : null;

  for (const [field, category] of Object.entries(fieldCategories)) {
    if (coveredCategories.has(category)) continue;
    withheld.add(category);
    if (eventObj && field === "assigneeEmail") {
      const assignee = eventObj["assignee"];
      if (typeof assignee === "object" && assignee !== null) {
        (assignee as Record<string, unknown>)["email"] = null;
      }
    } else if (eventObj && field in eventObj) {
      eventObj[field] = null;
    }
  }

  return { payload: cloned, withheldCategories: [...withheld] };
}

async function notifyTenantAdminsPaused(
  tenantId: string,
  subscriptionId: string,
  urlHost: string,
): Promise<void> {
  const [tenantRow] = await withTenantContext(tenantId, async (tx) => {
    const [marked] = await tx
      .update(eventSubscriptions)
      .set({ pausedNotifiedAt: new Date() })
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, subscriptionId),
          isNull(eventSubscriptions.pausedNotifiedAt),
        ),
      )
      .returning({ id: eventSubscriptions.id });
    if (!marked) return [];

    return tx
      .select({ zitadelOrgId: tenants.zitadelOrgId })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
  });

  if (!tenantRow?.zitadelOrgId) return;

  let adminIds: Set<string>;
  try {
    adminIds = await listUserIdsWithRole(tenantRow.zitadelOrgId, "admin");
  } catch (err) {
    logger.warn(
      { tenantId, subscriptionId, err: String(err) },
      "event-subscription: could not list tenant admins for pause notification",
    );
    return;
  }
  if (adminIds.size === 0) return;

  await withTenantContext(tenantId, async (tx) => {
    const [notif] = await tx
      .insert(notifications)
      .values({
        tenantId,
        type: "system.error",
        title: "Event subscription paused",
        body: `Webhook subscription to ${urlHost} was automatically paused after repeated delivery failures with no success in 24 hours.`,
        link: `/settings/event-subscriptions/${subscriptionId}`,
      })
      .returning({ id: notifications.id });
    if (!notif) return;

    await tx.insert(notificationRecipients).values(
      [...adminIds].slice(0, 20).map((userId) => ({
        tenantId,
        notificationId: notif.id,
        userId,
      })),
    );
  });
}

async function processJob(job: Job<EventSubscriptionJobData>): Promise<void> {
  const { tenantId, deliveryRowId, subscriptionId, deliveryId } = job.data;

  const active = await validateActiveTenant(tenantId, "Event subscription", {
    subscriptionId,
    deliveryId,
    jobId: job.id,
  });
  if (!active) {
    await withTenantContext(tenantId, (tx) =>
      tx
        .update(eventSubscriptionDeliveries)
        .set({ status: "held" })
        .where(
          and(
            eq(eventSubscriptionDeliveries.tenantId, tenantId),
            eq(eventSubscriptionDeliveries.id, deliveryRowId),
            eq(eventSubscriptionDeliveries.status, "queued"),
          ),
        ),
    );
    return;
  }

  if (!env.EVENT_SUBSCRIPTIONS_ENABLED) {
    await withTenantContext(tenantId, (tx) =>
      tx
        .update(eventSubscriptionDeliveries)
        .set({ status: "held" })
        .where(
          and(
            eq(eventSubscriptionDeliveries.tenantId, tenantId),
            eq(eventSubscriptionDeliveries.id, deliveryRowId),
            eq(eventSubscriptionDeliveries.status, "queued"),
          ),
        ),
    );
    return;
  }

  const preflight = await withTenantContext(tenantId, async (tx) => {
    const [delivery] = await tx
      .select()
      .from(eventSubscriptionDeliveries)
      .where(
        and(
          eq(eventSubscriptionDeliveries.tenantId, tenantId),
          eq(eventSubscriptionDeliveries.id, deliveryRowId),
        ),
      )
      .limit(1);
    if (
      !delivery ||
      delivery.status === "delivered" ||
      delivery.status === "dropped" ||
      delivery.status === "exhausted"
    ) {
      return { action: "skip" as const };
    }

    const [sub] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, subscriptionId),
        ),
      )
      .limit(1);
    if (sub?.status !== "active") {
      await tx
        .update(eventSubscriptionDeliveries)
        .set({ status: "held" })
        .where(
          and(
            eq(eventSubscriptionDeliveries.tenantId, tenantId),
            eq(eventSubscriptionDeliveries.id, deliveryRowId),
          ),
        );
      return { action: "skip" as const };
    }

    if (sub.registeredServiceId) {
      const [svc] = await tx
        .select({
          id: registeredServices.id,
          status: registeredServices.status,
          sourceSlug: registeredServices.sourceSlug,
        })
        .from(registeredServices)
        .where(
          and(
            eq(registeredServices.tenantId, tenantId),
            eq(registeredServices.id, sub.registeredServiceId),
          ),
        )
        .limit(1);

      if (svc?.status !== "active") {
        await tx
          .update(eventSubscriptionDeliveries)
          .set({ status: "held" })
          .where(
            and(
              eq(eventSubscriptionDeliveries.tenantId, tenantId),
              eq(eventSubscriptionDeliveries.id, deliveryRowId),
            ),
          );
        return { action: "skip" as const };
      }

      if (delivery.workItemId) {
        const [item] = await tx
          .select({
            sourceSystem: entityInstances.sourceSystem,
            createdBy: entityInstances.createdBy,
          })
          .from(entityInstances)
          .where(
            and(
              eq(entityInstances.tenantId, tenantId),
              eq(entityInstances.id, delivery.workItemId),
            ),
          )
          .limit(1);

        const reaches =
          item !== undefined &&
          (item.sourceSystem !== null
            ? svc.sourceSlug !== null && item.sourceSystem === svc.sourceSlug
            : item.createdBy === `service:${svc.id}`);

        if (!reaches) {
          await tx
            .update(eventSubscriptionDeliveries)
            .set({ status: "dropped", data: null })
            .where(
              and(
                eq(eventSubscriptionDeliveries.tenantId, tenantId),
                eq(eventSubscriptionDeliveries.id, deliveryRowId),
              ),
            );
          return { action: "skip" as const };
        }
      }
    }

    const [regEntry] = await tx
      .select({ categories: outboundDataRegisterEntries.categories })
      .from(outboundDataRegisterEntries)
      .where(
        and(
          eq(outboundDataRegisterEntries.tenantId, tenantId),
          eq(outboundDataRegisterEntries.flowKind, "event_subscription"),
          eq(outboundDataRegisterEntries.flowId, subscriptionId),
          eq(outboundDataRegisterEntries.status, "active"),
        ),
      )
      .limit(1);

    return {
      action: "deliver" as const,
      delivery,
      sub,
      coveredCategories: new Set(regEntry?.categories ?? []),
    };
  });

  if (preflight.action === "skip") return;

  const { delivery, sub, coveredCategories } = preflight;

  const rateResult = await checkRateLimit(
    connection,
    `rl:esub:${subscriptionId}`,
    env.EVENT_SUBSCRIPTION_SEND_RATE_LIMIT_PER_MIN,
    60,
  );
  if (!rateResult.allowed) {
    logger.warn(
      { tenantId, subscriptionId, deliveryId },
      "event-subscription: send rate limit reached — postponing attempt",
    );
    await job.moveToDelayed(Date.now() + RATE_LIMIT_POSTPONE_MS, job.token);
    throw new DelayedError();
  }

  const attemptNumber = job.attemptsMade + 1;
  const maxAttempts = job.opts.attempts ?? 1;
  const isLastAttempt = attemptNumber >= maxAttempts;

  const [attemptRow] = await withTenantContext(tenantId, (tx) =>
    tx
      .insert(eventSubscriptionAttempts)
      .values({
        tenantId,
        deliveryRowId,
        attemptNumber,
        status: "pending",
      })
      .returning({ id: eventSubscriptionAttempts.id }),
  );
  if (!attemptRow) {
    throw new Error("Failed to insert event_subscription_attempts row");
  }

  const startedAt = Date.now();
  try {
    let validatedIp: string;
    try {
      validatedIp = await assertEgressAllowed(sub.url, {
        extraBlockedCidrs: env.SSRF_BLOCK_CIDRS,
      });
    } catch (err) {
      logger.warn(
        { tenantId, subscriptionId, deliveryId, err: String(err) },
        "event-subscription: egress check blocked attempt",
      );
      throw new DeliveryEgressError(
        err instanceof Error ? err.message : String(err),
      );
    }

    const rawData =
      typeof delivery.data === "object" && delivery.data !== null
        ? (delivery.data as Record<string, unknown>)
        : {};
    const { payload: scrubbedData, withheldCategories } =
      scrubUncoveredPersonalData(
        delivery.eventType,
        rawData,
        coveredCategories,
      );

    if (withheldCategories.length > 0) {
      await withTenantContext(tenantId, async (tx) => {
        for (const cat of withheldCategories) {
          await tx
            .insert(outboundDataRegisterNotices)
            .values({
              tenantId,
              flowKind: "event_subscription",
              flowId: subscriptionId,
              category: cat,
            })
            .onConflictDoNothing();
        }
      });
    }

    const envelope = buildEventSubscriptionEnvelope({
      deliveryId,
      eventType: delivery.eventType,
      tenantId,
      subscriptionId,
      data: scrubbedData,
    });
    const rawBody = JSON.stringify(envelope);
    if (
      Buffer.byteLength(rawBody, "utf8") > MAX_EVENT_SUBSCRIPTION_ENVELOPE_BYTES
    ) {
      throw new DeliveryPermanentError(
        `Envelope exceeds max size of ${MAX_EVENT_SUBSCRIPTION_ENVELOPE_BYTES} bytes`,
      );
    }

    const secrets: string[] = [
      await decryptCredential(tenantId, sub.secretCiphertext),
    ];
    if (
      sub.previousSecretCiphertext &&
      sub.previousSecretExpiresAt &&
      sub.previousSecretExpiresAt.getTime() > Date.now()
    ) {
      secrets.push(
        await decryptCredential(tenantId, sub.previousSecretCiphertext),
      );
    }

    const headers = signEventSubscriptionRequest(secrets, rawBody, deliveryId);
    const httpStatus = await deliverPinnedHttps(
      sub.url,
      headers,
      rawBody,
      validatedIp,
    );

    const latencyMs = Date.now() - startedAt;
    await withTenantContext(tenantId, async (tx) => {
      await tx
        .update(eventSubscriptionAttempts)
        .set({ status: "success", httpStatus, latencyMs })
        .where(
          and(
            eq(eventSubscriptionAttempts.tenantId, tenantId),
            eq(eventSubscriptionAttempts.id, attemptRow.id),
          ),
        );
      await tx
        .update(eventSubscriptionDeliveries)
        .set({ status: "delivered", deliveredAt: new Date(), data: null })
        .where(
          and(
            eq(eventSubscriptionDeliveries.tenantId, tenantId),
            eq(eventSubscriptionDeliveries.id, deliveryRowId),
          ),
        );
    });

    outboundDeliveryAttemptsTotal.add(1, {
      path: "event_subscription",
      outcome: "success",
    });
    logger.info(
      {
        tenantId,
        subscriptionId,
        deliveryId,
        attemptNumber,
        httpStatus,
        latencyMs,
      },
      "event-subscription: delivery succeeded",
    );
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const { category, httpStatus, message } = classifyError(err);
    const isPermanent = err instanceof DeliveryPermanentError;

    if (isPermanent || isLastAttempt) {
      const didAutoPause = await withTenantContext(tenantId, async (tx) => {
        await tx
          .update(eventSubscriptionAttempts)
          .set({
            status: "exhausted",
            httpStatus,
            latencyMs,
            errorCategory: category,
            error: message,
          })
          .where(
            and(
              eq(eventSubscriptionAttempts.tenantId, tenantId),
              eq(eventSubscriptionAttempts.id, attemptRow.id),
            ),
          );
        await tx
          .update(eventSubscriptionDeliveries)
          .set({ status: "exhausted" })
          .where(
            and(
              eq(eventSubscriptionDeliveries.tenantId, tenantId),
              eq(eventSubscriptionDeliveries.id, deliveryRowId),
            ),
          );

        const cutoff = new Date(Date.now() - AUTO_PAUSE_LOOKBACK_MS);
        const [recentSuccess] = await tx
          .select({ id: eventSubscriptionDeliveries.id })
          .from(eventSubscriptionDeliveries)
          .where(
            and(
              eq(eventSubscriptionDeliveries.tenantId, tenantId),
              eq(eventSubscriptionDeliveries.subscriptionId, subscriptionId),
              eq(eventSubscriptionDeliveries.status, "delivered"),
              gte(eventSubscriptionDeliveries.deliveredAt, cutoff),
            ),
          )
          .limit(1);

        if (!recentSuccess) {
          const pausedRows = await tx
            .update(eventSubscriptions)
            .set({
              status: "paused",
              statusReason: "auto_paused_exhausted",
              statusChangedAt: new Date(),
              statusChangedBy: "system",
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(eventSubscriptions.tenantId, tenantId),
                eq(eventSubscriptions.id, subscriptionId),
                eq(eventSubscriptions.status, "active"),
              ),
            )
            .returning({ id: eventSubscriptions.id });
          return pausedRows.length > 0;
        }
        return false;
      });

      if (didAutoPause) {
        const host = (() => {
          try {
            return new URL(sub.url).hostname;
          } catch {
            return "unknown";
          }
        })();
        await notifyTenantAdminsPaused(tenantId, subscriptionId, host);
      }

      outboundDeliveryAttemptsTotal.add(1, {
        path: "event_subscription",
        outcome: category === "egress_blocked" ? "blocked" : "exhausted",
      });
      logger.error(
        {
          tenantId,
          subscriptionId,
          deliveryId,
          attemptNumber,
          category,
          httpStatus,
          error: message,
        },
        "event-subscription: delivery exhausted",
      );
    } else {
      const backoffMs = 45_000 * Math.pow(2, Math.max(attemptNumber - 1, 0));
      await withTenantContext(tenantId, (tx) =>
        tx
          .update(eventSubscriptionAttempts)
          .set({
            status: "failed",
            httpStatus,
            latencyMs,
            errorCategory: category,
            error: message,
            nextRetryAt: new Date(Date.now() + backoffMs),
          })
          .where(
            and(
              eq(eventSubscriptionAttempts.tenantId, tenantId),
              eq(eventSubscriptionAttempts.id, attemptRow.id),
            ),
          ),
      );
      outboundDeliveryAttemptsTotal.add(1, {
        path: "event_subscription",
        outcome: category === "egress_blocked" ? "blocked" : "failed",
      });
      logger.warn(
        {
          tenantId,
          subscriptionId,
          deliveryId,
          attemptNumber,
          category,
          httpStatus,
          error: message,
        },
        "event-subscription: delivery attempt failed — will retry",
      );
    }

    throw isPermanent ? new UnrecoverableError(message) : err;
  }
}

export const eventSubscriptionWorker = new Worker<EventSubscriptionJobData>(
  QUEUE_NAME,
  processJob,
  { connection, concurrency: 10 },
);

eventSubscriptionWorker.on("failed", (job, err) => {
  if (err instanceof DelayedError) return;
  logger.error(
    {
      jobId: job?.id,
      tenantId: job?.data.tenantId,
      subscriptionId: job?.data.subscriptionId,
      err: String(err),
      attemptsMade: job?.attemptsMade,
    },
    "event-subscription: job failed",
  );
});

export function stopEventSubscriptionWorker(): Promise<void> {
  return eventSubscriptionWorker.close();
}
