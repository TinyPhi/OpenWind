/**
 * Real-Postgres isolation, sequence concurrency, fan-out idempotency, and
 * held-event erasure tests for event emission (T7, #1604).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  db,
  tenants,
  entityTypes,
  entityInstances,
  workflows,
  tenantUsers,
  eventSubscriptions,
  eventSubscriptionDeliveries,
  workItemEventSequences,
  outboxEvents,
  withTenantContext,
} from "@platform/db";
import { env } from "@platform/config";
import {
  fanOutOutboxEvent,
  nextWorkItemEventSequence,
} from "../../src/event-subscription-fanout.js";
import { fanOutSubscriptions } from "../../src/outbox-poller.js";

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

let tenantAId = "";
let tenantBId = "";
let workflowAId = "";
let entityTypeAId = "";
let workItemAId = "";
let subAId = "";
let subBId = "";
const assignedUserId = `user-erasure-${SUFFIX}`;

describe("event subscription fan-out & sequence isolation (#1604 T7)", () => {
  beforeAll(async () => {
    const [tA] = await db
      .insert(tenants)
      .values({ name: "Fanout Tenant A", slug: `fanout-a-${SUFFIX}` })
      .returning({ id: tenants.id });
    const [tB] = await db
      .insert(tenants)
      .values({ name: "Fanout Tenant B", slug: `fanout-b-${SUFFIX}` })
      .returning({ id: tenants.id });
    tenantAId = tA!.id;
    tenantBId = tB!.id;

    await withTenantContext(tenantAId, async (tx) => {
      const [et] = await tx
        .insert(entityTypes)
        .values({
          tenantId: tenantAId,
          name: `ticket_${SUFFIX}`,
          plural: `tickets_${SUFFIX}`,
        })
        .returning({ id: entityTypes.id });
      entityTypeAId = et!.id;

      const [wf] = await tx
        .insert(workflows)
        .values({
          tenantId: tenantAId,
          entityTypeId: entityTypeAId,
          name: "Default",
          initialState: "open",
        })
        .returning({ id: workflows.id });
      workflowAId = wf!.id;

      const [item] = await tx
        .insert(entityInstances)
        .values({
          tenantId: tenantAId,
          entityTypeId: entityTypeAId,
          workflowId: workflowAId,
          currentState: "open",
          createdBy: "admin-a",
          assignedTo: assignedUserId,
        })
        .returning({ id: entityInstances.id });
      workItemAId = item!.id;

      await tx.insert(tenantUsers).values({
        tenantId: tenantAId,
        userId: assignedUserId,
        email: "erasure-target@example.invalid",
        displayName: "Target",
      });

      const [sub] = await tx
        .insert(eventSubscriptions)
        .values({
          tenantId: tenantAId,
          url: "https://hooks.a.example.invalid/fanout",
          eventTypes: ["work_item.created", "work_item.assigned"],
          secretCiphertext: "cipher-a",
          status: "disabled",
          createdBy: "admin-a",
        })
        .returning({ id: eventSubscriptions.id });
      subAId = sub!.id;
    });

    await withTenantContext(tenantBId, async (tx) => {
      const [sub] = await tx
        .insert(eventSubscriptions)
        .values({
          tenantId: tenantBId,
          url: "https://hooks.b.example.invalid/fanout",
          eventTypes: ["work_item.created", "work_item.assigned"],
          secretCiphertext: "cipher-b",
          status: "active",
          createdBy: "admin-b",
        })
        .returning({ id: eventSubscriptions.id });
      subBId = sub!.id;
    });
  });

  afterAll(async () => {
    await db
      .delete(eventSubscriptionDeliveries)
      .where(eq(eventSubscriptionDeliveries.tenantId, tenantAId));
    await db
      .delete(eventSubscriptions)
      .where(eq(eventSubscriptions.tenantId, tenantAId));
    await db
      .delete(workItemEventSequences)
      .where(eq(workItemEventSequences.tenantId, tenantAId));
    await db
      .delete(entityInstances)
      .where(eq(entityInstances.tenantId, tenantAId));
    await db.delete(workflows).where(eq(workflows.tenantId, tenantAId));
    await db.delete(entityTypes).where(eq(entityTypes.tenantId, tenantAId));
    await db.delete(tenantUsers).where(eq(tenantUsers.tenantId, tenantAId));
    await db.delete(tenants).where(eq(tenants.id, tenantAId));
    await db.delete(tenants).where(eq(tenants.id, tenantBId));
  });

  it("assigns strictly increasing sequences under concurrent writers and rolls back on abort (R5, V5)", async () => {
    const seqs = await Promise.all(
      Array.from({ length: 5 }, () =>
        withTenantContext(tenantAId, (tx) =>
          nextWorkItemEventSequence(tx, tenantAId, workItemAId),
        ),
      ),
    );
    expect([...seqs].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);

    await expect(
      withTenantContext(tenantAId, async (tx) => {
        await nextWorkItemEventSequence(tx, tenantAId, workItemAId);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");

    const nextSeq = await withTenantContext(tenantAId, (tx) =>
      nextWorkItemEventSequence(tx, tenantAId, workItemAId),
    );
    expect(nextSeq).toBe(6);

    const [stored] = await withTenantContext(tenantAId, (tx) =>
      tx
        .select({ lastSequence: workItemEventSequences.lastSequence })
        .from(workItemEventSequences)
        .where(
          and(
            eq(workItemEventSequences.tenantId, tenantAId),
            eq(workItemEventSequences.workItemId, workItemAId),
          ),
        ),
    );
    expect(stored?.lastSequence).toBe(6);
  });

  it("fans out only to tenant A (R13), is idempotent on replay (R4), and holds disabled deliveries (R7)", async () => {
    const outboxId = randomUUID();
    const row = {
      id: outboxId,
      tenantId: tenantAId,
      eventType: "entity.assigned",
      payload: { instanceId: workItemAId, assigneeId: assignedUserId },
      createdAt: new Date(),
    };

    await withTenantContext(tenantAId, (tx) => fanOutOutboxEvent(tx, row));
    await withTenantContext(tenantAId, (tx) => fanOutOutboxEvent(tx, row));

    const deliveriesA = await withTenantContext(tenantAId, (tx) =>
      tx
        .select()
        .from(eventSubscriptionDeliveries)
        .where(
          and(
            eq(eventSubscriptionDeliveries.tenantId, tenantAId),
            eq(eventSubscriptionDeliveries.outboxEventId, outboxId),
          ),
        ),
    );
    expect(deliveriesA).toHaveLength(1);
    expect(deliveriesA[0]?.subscriptionId).toBe(subAId);
    expect(deliveriesA[0]?.status).toBe("held");
    expect(deliveriesA[0]?.subjectUserIds).toEqual([assignedUserId]);

    const deliveriesB = await withTenantContext(tenantBId, (tx) =>
      tx
        .select()
        .from(eventSubscriptionDeliveries)
        .where(
          and(
            eq(eventSubscriptionDeliveries.tenantId, tenantBId),
            eq(eventSubscriptionDeliveries.subscriptionId, subBId),
          ),
        ),
    );
    expect(deliveriesB).toHaveLength(0);
  });

  it("fanOutSubscriptions() claims outbox_events and marks subscriptionsFannedOutAt in real Postgres", async () => {
    const prevEnabled = env.EVENT_SUBSCRIPTIONS_ENABLED;
    (
      env as { EVENT_SUBSCRIPTIONS_ENABLED: boolean }
    ).EVENT_SUBSCRIPTIONS_ENABLED = true;
    const outboxId = randomUUID();
    try {
      await withTenantContext(tenantAId, (tx) =>
        tx.insert(outboxEvents).values({
          id: outboxId,
          tenantId: tenantAId,
          eventType: "entity.created",
          version: 1,
          payload: { instanceId: workItemAId },
        }),
      );

      await fanOutSubscriptions();

      const [ob] = await withTenantContext(tenantAId, (tx) =>
        tx
          .select({ fannedOutAt: outboxEvents.subscriptionsFannedOutAt })
          .from(outboxEvents)
          .where(
            and(
              eq(outboxEvents.tenantId, tenantAId),
              eq(outboxEvents.id, outboxId),
            ),
          ),
      );
      expect(ob?.fannedOutAt).not.toBeNull();

      const deliveries = await withTenantContext(tenantAId, (tx) =>
        tx
          .select()
          .from(eventSubscriptionDeliveries)
          .where(
            and(
              eq(eventSubscriptionDeliveries.tenantId, tenantAId),
              eq(eventSubscriptionDeliveries.outboxEventId, outboxId),
            ),
          ),
      );
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]?.status).toBe("held");
    } finally {
      (
        env as { EVENT_SUBSCRIPTIONS_ENABLED: boolean }
      ).EVENT_SUBSCRIPTIONS_ENABLED = prevEnabled;
    }
  });
});
