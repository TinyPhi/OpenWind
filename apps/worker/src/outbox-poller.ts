import { and, asc, eq, inArray, lt, ne, notExists, sql } from "drizzle-orm";
import {
  db,
  deadLetterEvents,
  eventSubscriptionAttempts,
  eventSubscriptionDeliveries,
  outboxEvents,
  setOutboxSweeperRole,
  tenants,
  withTenantContext,
} from "@platform/db";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import { OUTBOUND_HANDOFF_EVENT } from "@platform/automation-engine";
import { runWithTraceparent, spanErrorMessage } from "@platform/telemetry";
import { AUTOMATION_EVENT_TYPES } from "./outbox-event-types.js";
import {
  automationQueue,
  eventSubscriptionQueue,
  notifyOutboundQueue,
} from "./queues.js";
import {
  fanOutOutboxEvent,
  type EventSubscriptionJobData,
  type OutboxFanoutRow,
} from "./event-subscription-fanout.js";

const BATCH_SIZE = 100;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const MAX_FANOUT_ATTEMPTS = 5;
const STALE_QUEUED_AGE_MS = 60_000;

let pollTimer: ReturnType<typeof setInterval> | null = null;
let activeTick: Promise<void> | null = null;
let lastStaleSweepAt = 0;

async function tick(): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      // This sweep is deliberately cross-tenant, so it can't set
      // app.tenant_id — see setOutboxSweeperRole's doc comment.
      await setOutboxSweeperRole(tx);

      // Only claims AUTOMATION_EVENT_TYPES (outbox-event-types.ts): the automation
      // triggers and the outbound handoff. A positive allowlist,
      // not a negative denylist: a denylist means every *new* outbox event type
      // that isn't an automation trigger (workflow.sla_scheduled, system.error,
      // and any future Phase 3 connector/system event) is claimed by default and
      // silently breaks its real consumer — which is exactly how the
      // workflow.sla_scheduled bug happened (this poller's 2s interval usually
      // wins the FOR UPDATE SKIP LOCKED race against sla-scheduler.ts's dedicated
      // 10s query, marks the row delivered, and hands it to automationWorker,
      // which rejects it with INVALID_EVENT_PAYLOAD — so sla-scheduler never sees
      // the row again and the SLA breach check is silently never scheduled).
      // With an allowlist, a new non-trigger event type is excluded by default
      // instead of requiring someone to remember to add it here. Found while
      // investigating #120's outbox-depth handling.
      //
      // Note (#378): PR #372 review (C1) had this query also exclude
      // workflow.transitioned rows with payload->>'triggeredBy' = 'automation'
      // — a temporary measure because, at the time, this poller's own
      // outbox-consuming pass would enqueue a SECOND, duplicate
      // executeAutomationRules call for the exact same transition that
      // transition.ts already ran synchronously and in-process. #143 Phase 2
      // (executor.ts's advisory-lock + completed-status dedup, keyed on
      // (ruleId, transitionEventId)) is now the real fix, so that exclusion
      // was removed — this poller claims and enqueues automation-triggered
      // workflow.transitioned rows like any other, and the consumer-side
      // dedup guarantees the async re-consumption is a no-op.
      const rows = await tx.execute<{
        id: string;
        tenant_id: string;
        event_type: string;
        version: number;
        payload: unknown;
      }>(sql`
        SELECT id, tenant_id, event_type, version, payload
        FROM outbox_events
        WHERE delivered_at IS NULL
          AND event_type IN (${sql.join(
            AUTOMATION_EVENT_TYPES.map((t) => sql`${t}`),
            sql`, `,
          )})
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED
        LIMIT ${BATCH_SIZE}
      `);

      if (rows.length === 0) return;

      // jobId is the outbox event ID — BullMQ deduplicates by jobId, so if the
      // delivered_at update below rolls back and this tick re-runs, re-adding the
      // same job is a no-op rather than producing a duplicate execution.
      await Promise.all(
        rows.map((row) => {
          if (row.event_type === OUTBOUND_HANDOFF_EVENT) {
            // Written by requestOutboundHandoff, so the payload has this shape.
            const { notificationId, traceparent } = row.payload as {
              notificationId: string;
              traceparent?: string;
            };
            return runWithTraceparent(traceparent, () =>
              notifyOutboundQueue.add(
                "dispatch",
                { notificationId, tenantId: row.tenant_id },
                { jobId: notificationId },
              ),
            );
          }
          return automationQueue.add(
            row.event_type,
            {
              outboxEventId: row.id,
              tenantId: row.tenant_id,
              eventType: row.event_type,
              version: row.version,
              payload: row.payload,
            },
            { jobId: row.id },
          );
        }),
      );

      await tx
        .update(outboxEvents)
        .set({ deliveredAt: new Date() })
        .where(
          inArray(
            outboxEvents.id,
            rows.map((r) => r.id),
          ),
        );

      logger.info({ count: rows.length }, "Outbox: delivered events to queue");
    });
  } catch (err) {
    logger.error({ err: spanErrorMessage(err) }, "Outbox poller tick failed");
  }
}

/**
 * M-3: Periodic sweep that re-enqueues `queued` delivery rows older than
 * `staleBeforeMs` (default 1 minute) that may have been orphaned if Redis
 * was unavailable or the worker restarted after the DB commit. Uses
 * `jobId = deliveryRowId`, which BullMQ deduplicates idempotently.
 */
export async function sweepStaleQueuedDeliveries(
  staleBeforeMs = STALE_QUEUED_AGE_MS,
): Promise<number> {
  if (!env.EVENT_SUBSCRIPTIONS_ENABLED) return 0;
  const cutoff = new Date(Date.now() - staleBeforeMs);
  let swept = 0;

  try {
    const activeTenants = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(ne(tenants.status, "deleted"));

    for (const tenant of activeTenants) {
      try {
        const staleRows = await withTenantContext(tenant.id, (tx) =>
          tx
            .select({
              id: eventSubscriptionDeliveries.id,
              subscriptionId: eventSubscriptionDeliveries.subscriptionId,
              deliveryId: eventSubscriptionDeliveries.deliveryId,
            })
            .from(eventSubscriptionDeliveries)
            .where(
              and(
                eq(eventSubscriptionDeliveries.tenantId, tenant.id),
                eq(eventSubscriptionDeliveries.status, "queued"),
                lt(eventSubscriptionDeliveries.createdAt, cutoff),
                notExists(
                  tx
                    .select({ id: eventSubscriptionAttempts.id })
                    .from(eventSubscriptionAttempts)
                    .where(
                      and(
                        eq(eventSubscriptionAttempts.tenantId, tenant.id),
                        eq(
                          eventSubscriptionAttempts.deliveryRowId,
                          eventSubscriptionDeliveries.id,
                        ),
                      ),
                    ),
                ),
              ),
            )
            .orderBy(asc(eventSubscriptionDeliveries.createdAt))
            .limit(BATCH_SIZE),
        );

        if (staleRows.length > 0) {
          await Promise.all(
            staleRows.map((row) =>
              eventSubscriptionQueue.add(
                "event-subscription",
                {
                  tenantId: tenant.id,
                  deliveryRowId: row.id,
                  subscriptionId: row.subscriptionId,
                  deliveryId: row.deliveryId,
                },
                { jobId: row.id },
              ),
            ),
          );
          swept += staleRows.length;
        }
      } catch (err) {
        logger.error(
          { tenantId: tenant.id, err: spanErrorMessage(err) },
          "Stale queued delivery sweep failed for tenant",
        );
      }
    }
  } catch (err) {
    logger.error(
      { err: spanErrorMessage(err) },
      "Stale queued delivery sweep failed",
    );
  }

  return swept;
}

export async function fanOutSubscriptions(): Promise<void> {
  if (!env.EVENT_SUBSCRIPTIONS_ENABLED) return;
  try {
    const jobsToEnqueue: EventSubscriptionJobData[] = [];

    await db.transaction(async (tx) => {
      await setOutboxSweeperRole(tx);
      const rows = await tx.execute<{
        id: string;
        tenant_id: string;
        event_type: string;
        payload: unknown;
        created_at: Date | string;
        work_item_sequence: number | string | null;
        fanout_attempts: number | string | null;
      }>(sql`
        SELECT id, tenant_id, event_type, payload, created_at, work_item_sequence, fanout_attempts
        FROM outbox_events
        WHERE subscriptions_fanned_out_at IS NULL
          AND (fanout_next_retry_at IS NULL OR fanout_next_retry_at <= now())
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED
        LIMIT ${BATCH_SIZE}
      `);
      if (rows.length === 0) return;

      const doneIds: string[] = [];
      const failedUpdates: Array<{
        id: string;
        attempts: number;
        nextRetryAt: Date;
      }> = [];
      for (const r of rows) {
        const workItemSequence =
          r.work_item_sequence === null ? null : Number(r.work_item_sequence);
        const outboxRow: OutboxFanoutRow = {
          id: r.id,
          tenantId: r.tenant_id,
          eventType: r.event_type,
          payload: r.payload,
          createdAt:
            r.created_at instanceof Date
              ? r.created_at
              : new Date(r.created_at),
          workItemSequence,
        };
        try {
          const jobs = await withTenantContext(outboxRow.tenantId, (tenantTx) =>
            fanOutOutboxEvent(tenantTx, outboxRow),
          );
          jobsToEnqueue.push(...jobs);
          doneIds.push(outboxRow.id);
        } catch (err) {
          const prevAttempts =
            typeof r.fanout_attempts === "number"
              ? r.fanout_attempts
              : Number(r.fanout_attempts ?? 0);
          const attempts =
            (Number.isFinite(prevAttempts) ? prevAttempts : 0) + 1;
          const backoffMs = Math.min(60_000, 2_000 * 2 ** (attempts - 1));
          const nextRetryAt = new Date(Date.now() + backoffMs);
          const message = spanErrorMessage(err);
          logger.error(
            {
              tenantId: outboxRow.tenantId,
              outboxEventId: outboxRow.id,
              attempts,
              err: message,
            },
            "Outbox subscription fan-out failed for row",
          );
          if (attempts >= MAX_FANOUT_ATTEMPTS) {
            try {
              await withTenantContext(outboxRow.tenantId, (tenantTx) =>
                tenantTx.insert(deadLetterEvents).values({
                  tenantId: outboxRow.tenantId,
                  originalEventId: outboxRow.id,
                  eventType: outboxRow.eventType,
                  payload:
                    typeof outboxRow.payload === "object" &&
                    outboxRow.payload !== null
                      ? outboxRow.payload
                      : {},
                  ruleId: null,
                  error: `Event subscription fan-out failed after ${attempts} attempts: ${message}`,
                  attemptCount: attempts,
                }),
              );
              doneIds.push(outboxRow.id);
              logger.error(
                {
                  tenantId: outboxRow.tenantId,
                  outboxEventId: outboxRow.id,
                  attempts,
                },
                "Outbox subscription fan-out permanently failed after max attempts; dead-lettered row",
              );
            } catch (dlqErr) {
              failedUpdates.push({
                id: outboxRow.id,
                attempts,
                nextRetryAt,
              });
              logger.error(
                {
                  tenantId: outboxRow.tenantId,
                  outboxEventId: outboxRow.id,
                  err: spanErrorMessage(dlqErr),
                },
                "Failed to write dead-letter event for failed fan-out; will retry",
              );
            }
          } else {
            failedUpdates.push({
              id: outboxRow.id,
              attempts,
              nextRetryAt,
            });
          }
        }
      }

      for (const failed of failedUpdates) {
        await tx
          .update(outboxEvents)
          .set({
            fanoutAttempts: failed.attempts,
            fanoutNextRetryAt: failed.nextRetryAt,
          })
          .where(eq(outboxEvents.id, failed.id));
      }

      if (doneIds.length > 0) {
        await tx
          .update(outboxEvents)
          .set({ subscriptionsFannedOutAt: new Date() })
          .where(inArray(outboxEvents.id, doneIds));
      }
    });

    if (jobsToEnqueue.length > 0) {
      await Promise.all(
        jobsToEnqueue.map((job) =>
          eventSubscriptionQueue.add("event-subscription", job, {
            jobId: job.deliveryRowId,
          }),
        ),
      );
    }

    const now = Date.now();
    if (now - lastStaleSweepAt >= STALE_QUEUED_AGE_MS) {
      lastStaleSweepAt = now;
      await sweepStaleQueuedDeliveries();
    }
  } catch (err) {
    logger.error(
      { err: spanErrorMessage(err) },
      "Outbox subscription fan-out tick failed",
    );
  }
}

export function startOutboxPoller(intervalMs = DEFAULT_POLL_INTERVAL_MS): void {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    activeTick = Promise.all([tick(), fanOutSubscriptions()]).then(() => {});
  }, intervalMs);
  logger.info({ intervalMs }, "Outbox poller started");
}

export async function stopOutboxPoller(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (activeTick) {
    await activeTick;
    activeTick = null;
  }
  logger.info({}, "Outbox poller stopped");
}
