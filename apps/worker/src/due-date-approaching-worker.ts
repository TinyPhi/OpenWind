/**
 * Due Date Approaching Worker — docs/specs/due-date.md R7.
 *
 * BullMQ worker that fires DUE_DATE_APPROACHING_LEAD_MS (2 days) before a
 * ticket's due date. Mirrors due-date-worker.ts's TOCTOU guard (re-checks the
 * instance still exists, isn't archived, and its due_date still equals the
 * value the job was scheduled for) for the same reason: due-date-scheduler.ts
 * enqueues this job once per `entity.due_date_scheduled` outbox row, and a
 * reschedule after that point supersedes the row but can't cancel an
 * already-enqueued BullMQ job.
 *
 * Additionally skips firing if the due date has already passed by the time
 * this job runs (e.g. the worker was down through the entire lead window) —
 * an "approaching" warning for an already-overdue ticket would be confusing;
 * the separate overdue path (due-date-worker.ts) covers that case.
 */

import { Worker } from "@platform/telemetry";
import { eq, and, sql } from "drizzle-orm";
import { withTenantContext, outboxEvents, entityInstances } from "@platform/db";
import { logger } from "@platform/logger";
import { connection } from "./queues.js";
import type { DueDateJobData } from "./due-date-scheduler.js";
import { validateActiveTenant } from "./tenant-guard.js";

export const dueDateApproachingWorker = new Worker<DueDateJobData>(
  "due-date-approaching",
  async (job) => {
    const { outboxEventId, tenantId, instanceId, entityTypeId, dueDate } =
      job.data;

    const active = await validateActiveTenant(
      tenantId,
      "Due date approaching check",
      { instanceId, outboxEventId, jobId: job.id },
    );
    if (!active) return;

    await withTenantContext(tenantId, async (tx) => {
      const [instance] = await tx
        .select({
          dueDate: entityInstances.dueDate,
          deletedAt: entityInstances.deletedAt,
        })
        .from(entityInstances)
        .where(
          and(
            eq(entityInstances.id, instanceId),
            eq(entityInstances.tenantId, tenantId),
          ),
        )
        .limit(1);

      if (!instance || instance.deletedAt) {
        logger.info(
          { tenantId, instanceId, outboxEventId },
          "Due date approaching: instance not found or archived — skipping",
        );
        return;
      }

      const scheduledTime = new Date(dueDate).getTime();
      const currentTime = instance.dueDate?.getTime() ?? null;
      if (currentTime !== scheduledTime) {
        logger.info(
          { tenantId, instanceId, outboxEventId, scheduledTime, currentTime },
          "Due date approaching: due_date changed since scheduling — skipping",
        );
        return;
      }

      if (scheduledTime <= Date.now()) {
        logger.info(
          { tenantId, instanceId, outboxEventId },
          "Due date approaching: due date already passed — skipping (overdue path covers this)",
        );
        return;
      }

      // One approaching event per ticket and due date, for the same reasons as the overdue job: a
      // retry, a re-add after a Redis flush, or a second job for the same date (a restore re-arms
      // one while the first is still queued) would send the people on the ticket two warnings. The
      // dueDate match is a string compare of two ISO strings (see due-date-worker.ts): changing how
      // either side formats the date would stop the match without any error.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`due-date-approaching:${tenantId}:${instanceId}`}, 0))`,
      );
      const [alreadyFired] = await tx
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.tenantId, tenantId),
            eq(outboxEvents.eventType, "entity.due_date_approaching"),
            sql`${outboxEvents.payload} ->> 'instanceId' = ${instanceId}`,
            sql`${outboxEvents.payload} ->> 'dueDate' = ${dueDate}`,
          ),
        )
        .limit(1);
      if (alreadyFired) {
        logger.info(
          { tenantId, instanceId, dueDate, outboxEventId },
          "Due date approaching: already fired for this due date — skipping",
        );
        return;
      }

      await tx.insert(outboxEvents).values({
        tenantId,
        eventType: "entity.due_date_approaching",
        version: 1,
        payload: {
          eventType: "entity.due_date_approaching",
          version: 1,
          tenantId,
          instanceId,
          entityTypeId,
          dueDate,
        },
      });

      logger.info(
        { tenantId, instanceId, dueDate, outboxEventId },
        "Due date approaching: outbox event written",
      );
    });
  },
  { connection },
);

dueDateApproachingWorker.on("failed", (job, err) => {
  logger.error(
    { jobId: job?.id, data: job?.data, err },
    "Due date approaching job failed",
  );
});
