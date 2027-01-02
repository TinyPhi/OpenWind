/**
 * event-subscription-fanout.ts
 *
 * Outbox-to-event-subscription fan-out and atomic per-work-item sequence
 * assignment (integration contract T7, #1604; docs/specs/event-subscriptions.md
 * R4, R5, R7, R9, R13, V1-V5).
 */

import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  type DbOrTx,
  deadLetterEvents,
  entityInstances,
  eventSubscriptionDeliveries,
  eventSubscriptions,
  registeredServices,
  tenantUsers,
  tenants,
  workflowEvents,
} from "@platform/db";
import {
  validateEventSubscriptionData,
  type EventSubscriptionData,
} from "@platform/connector-sdk";
import { env } from "@platform/config";
import { logger } from "@platform/logger";

export interface EventSubscriptionJobData {
  tenantId: string;
  deliveryRowId: string;
  subscriptionId: string;
  deliveryId: string;
}

export const OUTBOX_TO_PUBLIC_EVENT_TYPE: Readonly<Record<string, string>> = {
  "entity.created": "work_item.created",
  "entity.assigned": "work_item.assigned",
  "entity.unassigned": "work_item.assigned",
  "workflow.transitioned": "work_item.transitioned",
  "workflow.sla_breached": "work_item.sla_breached",
};

export interface OutboxFanoutRow {
  id: string;
  tenantId: string;
  eventType: string;
  payload: unknown;
  createdAt: Date;
}

/**
 * Atomically increments and returns the monotonic per-work-item sequence
 * (docs/specs/event-subscriptions.md R5, integration contract V5).
 *
 * Runs inside the caller's tenant transaction so aborted transactions roll back
 * without advancing the counter.
 */
export async function nextWorkItemEventSequence(
  tx: DbOrTx,
  tenantId: string,
  workItemId: string,
): Promise<number> {
  const rows = await tx.execute<{ last_sequence: string | number }>(sql`
    INSERT INTO work_item_event_sequences (tenant_id, work_item_id, last_sequence)
    VALUES (${tenantId}, ${workItemId}, 1)
    ON CONFLICT (tenant_id, work_item_id)
    DO UPDATE SET last_sequence = work_item_event_sequences.last_sequence + 1
    RETURNING last_sequence
  `);
  const raw = rows[0]?.last_sequence;
  const seq = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(seq) || seq < 1) {
    throw new Error(
      `Invalid sequence returned for workItem=${workItemId}: ${String(raw)}`,
    );
  }
  return seq;
}

function isServiceReachable(
  registeredServiceId: string | null,
  service: { id: string; sourceSlug: string | null } | undefined,
  workItem: { sourceSystem: string | null; createdBy: string | null },
): boolean {
  if (!registeredServiceId) return true;
  if (!service) return false;
  if (workItem.sourceSystem !== null) {
    return service.sourceSlug === workItem.sourceSystem;
  }
  return workItem.createdBy === `service:${registeredServiceId}`;
}

async function buildEventPayload(
  tx: DbOrTx,
  tenantId: string,
  outboxEventType: string,
  publicEventType: string,
  rawPayload: Record<string, unknown>,
  workItem: {
    currentState: string;
    assignedTo: string | null;
    dueDate: Date | null;
  },
  occurredAt: Date,
): Promise<{
  event: Record<string, unknown>;
  subjectUserIds: string[];
}> {
  switch (publicEventType) {
    case "work_item.created": {
      const event: Record<string, unknown> = {
        state: workItem.currentState,
      };
      if (typeof rawPayload["emailMatched"] === "boolean") {
        event["emailMatched"] = rawPayload["emailMatched"];
      }
      return { event, subjectUserIds: [] };
    }
    case "work_item.assigned": {
      if (outboxEventType === "entity.unassigned") {
        return { event: { assignee: null }, subjectUserIds: [] };
      }
      const assigneeId =
        typeof rawPayload["assigneeId"] === "string"
          ? rawPayload["assigneeId"]
          : workItem.assignedTo;
      if (!assigneeId) {
        return { event: { assignee: null }, subjectUserIds: [] };
      }
      const [user] = await tx
        .select({ email: tenantUsers.email })
        .from(tenantUsers)
        .where(
          and(
            eq(tenantUsers.tenantId, tenantId),
            eq(tenantUsers.userId, assigneeId),
          ),
        )
        .limit(1);
      return {
        event: {
          assignee: {
            email: user?.email ?? null,
            matched: Boolean(user),
          },
        },
        subjectUserIds: [assigneeId],
      };
    }
    case "work_item.transitioned": {
      const event: Record<string, unknown> = {
        fromState:
          typeof rawPayload["fromState"] === "string"
            ? rawPayload["fromState"]
            : null,
        toState:
          typeof rawPayload["toState"] === "string"
            ? rawPayload["toState"]
            : workItem.currentState,
      };
      let comment: string | null | undefined =
        typeof rawPayload["comment"] === "string" ||
        rawPayload["comment"] === null
          ? (rawPayload["comment"] as string | null)
          : undefined;
      let commentActorId: string | null =
        typeof rawPayload["actorId"] === "string"
          ? rawPayload["actorId"]
          : null;

      if (
        comment === undefined &&
        typeof rawPayload["workflowEventId"] === "string"
      ) {
        const [wfEvent] = await tx
          .select({
            comment: workflowEvents.comment,
            actorId: workflowEvents.actorId,
          })
          .from(workflowEvents)
          .where(
            and(
              eq(workflowEvents.tenantId, tenantId),
              eq(workflowEvents.id, rawPayload["workflowEventId"]),
            ),
          )
          .limit(1);
        if (wfEvent) {
          comment = wfEvent.comment;
          if (!commentActorId && wfEvent.actorId) {
            commentActorId = wfEvent.actorId;
          }
        }
      }

      if (comment !== undefined) {
        event["comment"] = comment;
      }
      if (
        typeof rawPayload["decidedOnVersion"] === "string" ||
        rawPayload["decidedOnVersion"] === null
      ) {
        event["decidedOnVersion"] = rawPayload["decidedOnVersion"];
      }
      const subjectUserIds =
        typeof comment === "string" && comment.length > 0 && commentActorId
          ? [commentActorId]
          : [];
      return { event, subjectUserIds };
    }
    case "work_item.sla_breached": {
      const dueAt =
        typeof rawPayload["dueAt"] === "string"
          ? rawPayload["dueAt"]
          : workItem.dueDate
            ? workItem.dueDate.toISOString()
            : typeof rawPayload["breachedAt"] === "string"
              ? rawPayload["breachedAt"]
              : occurredAt.toISOString();
      return {
        event: { dueAt },
        subjectUserIds: [],
      };
    }
    default:
      throw new Error(`Unsupported public eventType: ${publicEventType}`);
  }
}

/**
 * Fans out a single `outbox_events` row into `event_subscription_deliveries`
 * inside `withTenantContext(outboxRow.tenantId, ...)`.
 *
 * Returns BullMQ jobs to enqueue AFTER the caller's transaction commits.
 */
export async function fanOutOutboxEvent(
  tx: DbOrTx,
  outboxRow: OutboxFanoutRow,
): Promise<EventSubscriptionJobData[]> {
  const publicEventType = OUTBOX_TO_PUBLIC_EVENT_TYPE[outboxRow.eventType];
  if (!publicEventType) {
    return [];
  }

  const rawPayload =
    typeof outboxRow.payload === "object" && outboxRow.payload !== null
      ? (outboxRow.payload as Record<string, unknown>)
      : {};
  const instanceId =
    typeof rawPayload["instanceId"] === "string"
      ? rawPayload["instanceId"]
      : null;
  if (!instanceId) {
    return [];
  }

  const [workItem] = await tx
    .select({
      id: entityInstances.id,
      workflowId: entityInstances.workflowId,
      currentState: entityInstances.currentState,
      assignedTo: entityInstances.assignedTo,
      dueDate: entityInstances.dueDate,
      createdBy: entityInstances.createdBy,
      sourceSystem: entityInstances.sourceSystem,
      externalRef: entityInstances.externalRef,
      sourceVersion: entityInstances.sourceVersion,
      sourceRevision: entityInstances.sourceRevision,
    })
    .from(entityInstances)
    .where(
      and(
        eq(entityInstances.tenantId, outboxRow.tenantId),
        eq(entityInstances.id, instanceId),
        isNull(entityInstances.deletedAt),
      ),
    )
    .limit(1);

  // R4: An event for an entity with no workflow (or deleted/missing) is not published.
  if (!workItem?.workflowId) {
    return [];
  }
  // M-2: Reassignment (A -> B) emits both entity.assigned and entity.unassigned;
  // only publish assignee: null when the item actually has no current assignee.
  if (
    outboxRow.eventType === "entity.unassigned" &&
    workItem.assignedTo !== null
  ) {
    return [];
  }
  const workflowId = workItem.workflowId;

  // R5 / G-3: Assign a sequence to every published event, even if 0 subscriptions match,
  // so a subscription registered later continues the work item's numbering. On replay
  // (if the outer outbox update failed after fan-out committed), reuse the existing
  // delivery's sequence rather than burning a new sequence number.
  const [existingDelivery] = await tx
    .select({ sequence: eventSubscriptionDeliveries.sequence })
    .from(eventSubscriptionDeliveries)
    .where(
      and(
        eq(eventSubscriptionDeliveries.tenantId, outboxRow.tenantId),
        eq(eventSubscriptionDeliveries.outboxEventId, outboxRow.id),
      ),
    )
    .limit(1);

  const sequence =
    existingDelivery?.sequence ??
    (await nextWorkItemEventSequence(tx, outboxRow.tenantId, workItem.id));

  const subs = await tx
    .select({
      id: eventSubscriptions.id,
      registeredServiceId: eventSubscriptions.registeredServiceId,
      eventTypes: eventSubscriptions.eventTypes,
      workflowIds: eventSubscriptions.workflowIds,
      status: eventSubscriptions.status,
    })
    .from(eventSubscriptions)
    .where(
      and(
        eq(eventSubscriptions.tenantId, outboxRow.tenantId),
        sql`${eventSubscriptions.eventTypes} @> ARRAY[${publicEventType}]::text[]`,
      ),
    );

  const candidateSubs = subs.filter(
    (s) =>
      s.eventTypes.includes(publicEventType) &&
      (s.workflowIds === null || s.workflowIds.includes(workflowId)),
  );
  if (candidateSubs.length === 0) {
    return [];
  }

  const serviceIds = [
    ...new Set(
      candidateSubs
        .map((s) => s.registeredServiceId)
        .filter((id): id is string => id !== null),
    ),
  ];
  const serviceById = new Map<
    string,
    { id: string; status: string; sourceSlug: string | null }
  >();
  if (serviceIds.length > 0) {
    const services = await tx
      .select({
        id: registeredServices.id,
        status: registeredServices.status,
        sourceSlug: registeredServices.sourceSlug,
      })
      .from(registeredServices)
      .where(
        and(
          eq(registeredServices.tenantId, outboxRow.tenantId),
          inArray(registeredServices.id, serviceIds),
        ),
      );
    for (const svc of services) {
      serviceById.set(svc.id, svc);
    }
  }

  const matchingSubs = candidateSubs.filter((sub) =>
    isServiceReachable(
      sub.registeredServiceId,
      sub.registeredServiceId
        ? serviceById.get(sub.registeredServiceId)
        : undefined,
      workItem,
    ),
  );
  if (matchingSubs.length === 0) {
    return [];
  }

  const [tenant] = await tx
    .select({ status: tenants.status })
    .from(tenants)
    .where(eq(tenants.id, outboxRow.tenantId))
    .limit(1);

  const occurredAt = outboxRow.createdAt;
  const { event, subjectUserIds } = await buildEventPayload(
    tx,
    outboxRow.tenantId,
    outboxRow.eventType,
    publicEventType,
    rawPayload,
    workItem,
    occurredAt,
  );

  const dataCandidate: EventSubscriptionData = {
    contractVersion: 1,
    sequence,
    occurredAt: occurredAt.toISOString(),
    workItem: {
      id: workItem.id,
      workflowId: workItem.workflowId,
      state: workItem.currentState,
      dueDate: workItem.dueDate ? workItem.dueDate.toISOString() : null,
    },
    source:
      workItem.sourceSystem && workItem.externalRef
        ? {
            sourceSystem: workItem.sourceSystem,
            externalRef: workItem.externalRef,
            sourceVersion: workItem.sourceVersion,
            sourceRevision: workItem.sourceRevision,
          }
        : null,
    event,
  };

  const validation = validateEventSubscriptionData(
    publicEventType,
    dataCandidate,
  );
  if (!validation.ok) {
    logger.error(
      {
        tenantId: outboxRow.tenantId,
        outboxEventId: outboxRow.id,
        publicEventType,
        reason: validation.reason,
      },
      "event-subscription fan-out: refusing invalid contract envelope",
    );
    await tx.insert(deadLetterEvents).values({
      tenantId: outboxRow.tenantId,
      originalEventId: outboxRow.id,
      eventType: outboxRow.eventType,
      payload: rawPayload,
      ruleId: null,
      error: `Event subscription envelope validation failed: ${validation.reason}`,
      attemptCount: 1,
    });
    return [];
  }

  const jobsToEnqueue: EventSubscriptionJobData[] = [];
  for (const sub of matchingSubs) {
    const svc = sub.registeredServiceId
      ? serviceById.get(sub.registeredServiceId)
      : undefined;
    const deliverable =
      env.EVENT_SUBSCRIPTIONS_ENABLED &&
      tenant?.status === "active" &&
      sub.status === "active" &&
      (!sub.registeredServiceId || svc?.status === "active");

    const status = deliverable ? "queued" : "held";
    const deliveryId = randomUUID();

    const inserted = await tx
      .insert(eventSubscriptionDeliveries)
      .values({
        tenantId: outboxRow.tenantId,
        subscriptionId: sub.id,
        outboxEventId: outboxRow.id,
        deliveryId,
        eventType: publicEventType,
        workItemId: workItem.id,
        sequence,
        occurredAt,
        data: validation.data,
        subjectUserIds,
        status,
      })
      .onConflictDoNothing()
      .returning({
        id: eventSubscriptionDeliveries.id,
        deliveryId: eventSubscriptionDeliveries.deliveryId,
        status: eventSubscriptionDeliveries.status,
      });

    const row = inserted[0];
    if (row?.status === "queued") {
      jobsToEnqueue.push({
        tenantId: outboxRow.tenantId,
        deliveryRowId: row.id,
        subscriptionId: sub.id,
        deliveryId: row.deliveryId,
      });
    }
  }

  return jobsToEnqueue;
}
