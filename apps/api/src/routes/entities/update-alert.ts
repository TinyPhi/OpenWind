import { zValidator } from "../../lib/validator.js";
import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { requireAuth, requireRole } from "@platform/auth";
import {
  entityInstances,
  ticketAlerts,
  outboxEvents,
  withTenantContext,
} from "@platform/db";
import { factory } from "./factory.js";
import { explicitAccessListUserIds } from "../../lib/entity-access.js";
import { voidPendingAlertOutboxRows } from "../../lib/alert-outbox.js";
import {
  AlertJobRemovalTimeoutError,
  awaitAlertJobRemoval,
  rescheduleIfAlertJobRemoved,
} from "../../lib/alert-job-removal.js";
import {
  ticketAlertsQueue,
  ticketAlertJobId,
} from "../../lib/ticket-alerts-queue.js";

const UpdateAlertSchema = z.object({
  note: z.string().min(1).max(2000).optional(),
  fireAt: z.string().datetime().optional(),
  scope: z.enum(["me", "all"]).optional(),
});

export const updateAlertHandler = factory.createHandlers(
  requireAuth(),
  requireRole("admin", "agent", "user"),
  zValidator("json", UpdateAlertSchema),
  async (c) => {
    const instanceId = c.req.param("id") ?? "";
    const alertId = c.req.param("alertId") ?? "";
    const { tenantId, userId } = c.get("auth");
    const patch = c.req.valid("json");

    if (patch.fireAt && new Date(patch.fireAt).getTime() <= Date.now()) {
      return c.json(
        { error: "FIRE_AT_IN_PAST", message: "fireAt must be in the future" },
        422,
      );
    }

    let removal: Promise<number> | undefined;
    const edit = withTenantContext(tenantId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(ticketAlerts)
        .where(
          and(
            eq(ticketAlerts.id, alertId),
            eq(ticketAlerts.instanceId, instanceId),
            eq(ticketAlerts.tenantId, tenantId),
          ),
        )
        .limit(1);

      if (!existing) return { status: 404 as const };
      if (existing.createdBy !== userId) {
        // scope='all' alerts are visible to other ticket-access holders (§R2),
        // so existence isn't secret — 403 is the correct response here.
        // scope='me' alerts are private; 404 hides existence from non-creators.
        return existing.scope === "all"
          ? { status: 403 as const }
          : { status: 404 as const };
      }
      if (existing.status !== "pending") {
        return { status: 409 as const };
      }

      const nextScope = patch.scope ?? existing.scope;
      const nextFireAt = patch.fireAt
        ? new Date(patch.fireAt)
        : existing.fireAt;

      let recipientsSnapshot = existing.recipientsSnapshot;
      if (nextScope === "all" && existing.scope !== "all") {
        const [instance] = await tx
          .select({
            createdBy: entityInstances.createdBy,
            assignedTo: entityInstances.assignedTo,
            fields: entityInstances.fields,
          })
          .from(entityInstances)
          .where(
            and(
              eq(entityInstances.id, instanceId),
              eq(entityInstances.tenantId, tenantId),
            ),
          )
          .limit(1);
        recipientsSnapshot = instance
          ? explicitAccessListUserIds(instance, userId)
          : null;
      } else if (nextScope === "me") {
        recipientsSnapshot = null;
      }

      const [updated] = await tx
        .update(ticketAlerts)
        .set({
          note: patch.note ?? existing.note,
          fireAt: nextFireAt,
          scope: nextScope,
          recipientsSnapshot,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(ticketAlerts.id, alertId),
            eq(ticketAlerts.tenantId, tenantId),
          ),
        )
        .returning();

      // Void any not-yet-polled outbox row from creation (or a prior rapid
      // edit) before inserting the fresh one — otherwise the scheduler could
      // poll the stale row first and silently keep the OLD schedule (BullMQ
      // ignores a second add() with the same jobId). See alert-outbox.ts.
      await voidPendingAlertOutboxRows(tx, alertId);
      await tx.insert(outboxEvents).values({
        tenantId,
        eventType: "ticket.alert_scheduled",
        version: 1,
        payload: { alertId, fireAt: nextFireAt.toISOString() },
      });

      // Cancel any already-enqueued job only now that ownership+status passed: doing this before
      // the authorization check would let anyone who merely knows/guesses an alertId cancel its
      // scheduled job via Redis. It has to happen before the commit. Once the new outbox row is
      // visible the scheduler may poll it at any moment; its add() is ignored while the old job
      // exists, and removing the job after that would leave the alert with no job at all.
      // The price: Redis does not roll back. If the wait times out or the commit fails, the job can be
      // gone while the row still says the old time; the catch below schedules it again.
      removal = ticketAlertsQueue.remove(ticketAlertJobId(alertId));
      await awaitAlertJobRemoval(removal);

      return { status: 200 as const, alert: updated };
    });

    let result: Awaited<typeof edit>;
    try {
      result = await edit;
    } catch (err) {
      // Not awaited: with Redis down it settles only when Redis is back.
      if (removal) void rescheduleIfAlertJobRemoved(removal, tenantId, alertId);
      if (err instanceof AlertJobRemovalTimeoutError) {
        return c.json(
          {
            error: "SERVICE_UNAVAILABLE",
            message: "The reminder could not be changed. Try again shortly.",
          },
          503,
        );
      }
      throw err;
    }

    if (result.status === 404) {
      return c.json({ error: "NOT_FOUND", message: "Alert not found" }, 404);
    }
    if (result.status === 403) {
      return c.json(
        { error: "FORBIDDEN", message: "Not the alert creator" },
        403,
      );
    }
    if (result.status === 409) {
      return c.json(
        {
          error: "ALERT_NOT_PENDING",
          message: "Alert already fired or cancelled",
        },
        409,
      );
    }

    return c.json({ data: result.alert });
  },
);
