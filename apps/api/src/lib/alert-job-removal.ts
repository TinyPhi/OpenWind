import { and, eq } from "drizzle-orm";
import { outboxEvents, ticketAlerts, withTenantContext } from "@platform/db";
import { logger } from "@platform/logger";
import { voidPendingAlertOutboxRows } from "./alert-outbox.js";

/** How long a reminder edit may hold its transaction open while it waits for Redis. */
export const ALERT_JOB_REMOVAL_TIMEOUT_MS = 2_000;

export class AlertJobRemovalTimeoutError extends Error {
  constructor() {
    super("Removing the scheduled reminder job timed out");
    this.name = "AlertJobRemovalTimeoutError";
  }
}

/**
 * Waits for a job removal, but not without end: the shared Redis connection retries forever
 * (`maxRetriesPerRequest: null`), and the caller holds a database connection and a row lock.
 * Unlike withRedisTimeout this throws, so the caller's transaction rolls back.
 */
export async function awaitAlertJobRemoval(
  removal: Promise<number>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      removal,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new AlertJobRemovalTimeoutError()),
          ALERT_JOB_REMOVAL_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * For an edit that was rolled back: if its job removal went through all the same, schedules the
 * reminder again from the stored row. That can be long after the edit failed, because a removal that
 * timed out stays queued in the Redis client and runs when Redis is back.
 *
 * The row lock orders this against another edit of the same reminder. A process that stops, or a
 * database that is down, at this moment still leaves the reminder without a job; the latter is logged.
 */
export async function rescheduleIfAlertJobRemoved(
  removal: Promise<number>,
  tenantId: string,
  alertId: string,
): Promise<void> {
  try {
    if ((await removal) === 0) return;
    await withTenantContext(tenantId, async (tx) => {
      const [alert] = await tx
        .select({ status: ticketAlerts.status, fireAt: ticketAlerts.fireAt })
        .from(ticketAlerts)
        .where(
          and(
            eq(ticketAlerts.id, alertId),
            eq(ticketAlerts.tenantId, tenantId),
          ),
        )
        .limit(1)
        .for("update");
      if (alert?.status !== "pending") return;
      await voidPendingAlertOutboxRows(tx, alertId);
      await tx.insert(outboxEvents).values({
        tenantId,
        eventType: "ticket.alert_scheduled",
        version: 1,
        payload: { alertId, fireAt: alert.fireAt.toISOString() },
      });
    });
  } catch (err) {
    logger.error(
      { err, tenantId, alertId },
      "Could not check or restore a reminder's job after a failed edit",
    );
  }
}
