import { outboxEvents, type DbOrTx } from "@platform/db";
import { currentTraceparent } from "@platform/telemetry";

/** Outbox event the outbox poller turns into a "notify-outbound" job. */
export const OUTBOUND_HANDOFF_EVENT = "notification.outbound_requested";

/**
 * Asks for a saved notification to be sent out (#1695). The request is a row in the same
 * transaction as the notification, so the job is queued only once both are committed. Queueing
 * here instead let the worker look for a notification that was not there yet, and give up.
 */
export async function requestOutboundHandoff(
  db: DbOrTx,
  tenantId: string,
  notificationId: string,
): Promise<void> {
  // The poller queues the job later, outside this rule run's trace (#1726).
  const traceparent = currentTraceparent();
  await db.insert(outboxEvents).values({
    tenantId,
    eventType: OUTBOUND_HANDOFF_EVENT,
    payload: { notificationId, ...(traceparent && { traceparent }) },
    // Not for the notification hub, the outbox's other consumer. Left unset, the
    // row would never qualify for the retention sweep.
    notifiedDeliveredAt: new Date(),
  });
}
