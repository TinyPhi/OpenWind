/**
 * Real-Postgres tenant isolation, RLS, and FK clearing tests for event
 * subscriptions (#1237, docs/specs/event-subscriptions.md R1, R13).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  db,
  tenants,
  registeredServices,
  eventSubscriptions,
  eventSubscriptionDeliveries,
  eventSubscriptionAttempts,
  workItemEventSequences,
  outboundDataRegisterEntries,
  withTenantContext,
  withTenantPurgeContext,
} from "@platform/db";
import {
  getAdminSubscription,
  deleteSubscription,
  approveSubscription,
  enableSubscription,
} from "../../src/services/event-subscriptions/service.js";
import {
  writeRegisterEntry,
  retireRegisterEntry,
} from "../../src/services/outbound-data-register/service.js";
import { eraseUserFromTenant } from "../../src/services/user-erasure.js";

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

let tenantAId: string;
let tenantBId: string;
let serviceBId: string;
let subAId: string;
let delAId: string;
let attAId: string;
let workItemAId: string;

describe("event subscriptions — real Postgres isolation & FK clearing (#1237)", () => {
  beforeAll(async () => {
    const [tA] = await db
      .insert(tenants)
      .values({ name: "EventSub Tenant A", slug: `esub-a-${SUFFIX}` })
      .returning({ id: tenants.id });
    const [tB] = await db
      .insert(tenants)
      .values({ name: "EventSub Tenant B", slug: `esub-b-${SUFFIX}` })
      .returning({ id: tenants.id });
    tenantAId = tA!.id;
    tenantBId = tB!.id;

    const [sB] = await db
      .insert(registeredServices)
      .values({
        tenantId: tenantBId,
        name: "Service B",
        contactEmail: "ops@b.example.invalid",
        status: "active",
      })
      .returning({ id: registeredServices.id });
    serviceBId = sB!.id;

    workItemAId = randomUUID();

    await withTenantContext(tenantAId, async (tx) => {
      const [sub] = await tx
        .insert(eventSubscriptions)
        .values({
          tenantId: tenantAId,
          url: "https://hooks.a.example.invalid/events",
          eventTypes: ["work_item.created", "work_item.assigned"],
          secretCiphertext: "ciphertext-a",
          status: "active",
          createdBy: "admin-a",
        })
        .returning({ id: eventSubscriptions.id });
      subAId = sub!.id;

      const [del] = await tx
        .insert(eventSubscriptionDeliveries)
        .values({
          tenantId: tenantAId,
          subscriptionId: subAId,
          deliveryId: randomUUID(),
          eventType: "work_item.assigned",
          workItemId: workItemAId,
          sequence: 1,
          occurredAt: new Date(),
          data: { event: { assignee: { email: "a@example.invalid" } } },
          subjectUserIds: ["user-a"],
          status: "held",
        })
        .returning({ id: eventSubscriptionDeliveries.id });
      delAId = del!.id;

      const [att] = await tx
        .insert(eventSubscriptionAttempts)
        .values({
          tenantId: tenantAId,
          deliveryRowId: delAId,
          attemptNumber: 1,
          status: "failed",
          httpStatus: 500,
        })
        .returning({ id: eventSubscriptionAttempts.id });
      attAId = att!.id;

      await tx.insert(workItemEventSequences).values({
        tenantId: tenantAId,
        workItemId: workItemAId,
        lastSequence: 1,
      });
    });
  });

  afterAll(async () => {
    await withTenantPurgeContext(tenantAId, async (tx) => {
      await tx
        .delete(outboundDataRegisterEntries)
        .where(eq(outboundDataRegisterEntries.tenantId, tenantAId));
    });
    await withTenantContext(tenantAId, async (tx) => {
      await tx
        .delete(eventSubscriptionAttempts)
        .where(eq(eventSubscriptionAttempts.tenantId, tenantAId));
      await tx
        .delete(eventSubscriptionDeliveries)
        .where(eq(eventSubscriptionDeliveries.tenantId, tenantAId));
      await tx
        .delete(eventSubscriptions)
        .where(eq(eventSubscriptions.tenantId, tenantAId));
      await tx
        .delete(workItemEventSequences)
        .where(eq(workItemEventSequences.tenantId, tenantAId));
    });
    await db
      .delete(registeredServices)
      .where(eq(registeredServices.tenantId, tenantBId));
    await db.delete(tenants).where(eq(tenants.id, tenantAId));
    await db.delete(tenants).where(eq(tenants.id, tenantBId));
  });

  it("enforces RLS across all four tables when queried under tenant B context", async () => {
    await withTenantContext(tenantBId, async (tx) => {
      const subs = await tx
        .select()
        .from(eventSubscriptions)
        .where(eq(eventSubscriptions.id, subAId));
      expect(subs).toHaveLength(0);

      const dels = await tx
        .select()
        .from(eventSubscriptionDeliveries)
        .where(eq(eventSubscriptionDeliveries.id, delAId));
      expect(dels).toHaveLength(0);

      const atts = await tx
        .select()
        .from(eventSubscriptionAttempts)
        .where(eq(eventSubscriptionAttempts.id, attAId));
      expect(atts).toHaveLength(0);

      const seqs = await tx
        .select()
        .from(workItemEventSequences)
        .where(eq(workItemEventSequences.workItemId, workItemAId));
      expect(seqs).toHaveLength(0);
    });
  });

  it("rejects cross-tenant composite FK to registered_services", async () => {
    await expect(
      withTenantContext(tenantAId, (tx) =>
        tx.insert(eventSubscriptions).values({
          tenantId: tenantAId,
          registeredServiceId: serviceBId,
          url: "https://hooks.a.example.invalid/bad",
          eventTypes: ["work_item.created"],
          secretCiphertext: "ciphertext",
          status: "pending_approval",
          createdBy: "admin-a",
        }),
      ),
    ).rejects.toThrow();
  });

  it("returns 404 (SUBSCRIPTION_NOT_FOUND) when tenant B accesses or deletes tenant A subscription", async () => {
    await expect(getAdminSubscription(tenantBId, subAId)).rejects.toMatchObject(
      {
        code: "SUBSCRIPTION_NOT_FOUND",
      },
    );
    await expect(
      deleteSubscription({
        tenantId: tenantBId,
        id: subAId,
        actorId: "admin-b",
        actorType: "user",
      }),
    ).rejects.toMatchObject({ code: "SUBSCRIPTION_NOT_FOUND" });
  });

  it("clears event_subscription_id on retired outbound_data_register_entries via ON DELETE SET NULL without failing trigger", async () => {
    let subToDeleteId = "";
    let regEntryId = "";

    await withTenantContext(tenantAId, async (tx) => {
      const [sub] = await tx
        .insert(eventSubscriptions)
        .values({
          tenantId: tenantAId,
          url: "https://hooks.a.example.invalid/retire-fk",
          eventTypes: ["work_item.assigned"],
          secretCiphertext: "ciphertext-fk",
          status: "active",
          createdBy: "admin-a",
        })
        .returning({ id: eventSubscriptions.id });
      subToDeleteId = sub!.id;

      const entry = await writeRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId: subToDeleteId,
        eventSubscriptionId: subToDeleteId,
        recipientName: "admin subscription",
        recipientHosts: ["https://hooks.a.example.invalid/retire-fk"],
        categories: ["work_contact_email"],
        actorId: "admin-a",
        actorKind: "user",
      });
      regEntryId = entry.id;

      await retireRegisterEntry(tx, {
        tenantId: tenantAId,
        flowKind: "event_subscription",
        flowId: subToDeleteId,
        actorId: "admin-a",
        actorKind: "user",
        reason: "flow_deleted",
      });

      await tx
        .delete(eventSubscriptions)
        .where(eq(eventSubscriptions.id, subToDeleteId));

      const [after] = await tx
        .select({
          eventSubscriptionId: outboundDataRegisterEntries.eventSubscriptionId,
          status: outboundDataRegisterEntries.status,
        })
        .from(outboundDataRegisterEntries)
        .where(eq(outboundDataRegisterEntries.id, regEntryId));

      expect(after?.status).toBe("retired");
      expect(after?.eventSubscriptionId).toBeNull();
    });
  });

  it("re-queues held deliveries when re-enabled (M-2) and enforces approval guards (G-3, G-4)", async () => {
    let pendingSubId = "";
    let heldDeliveryRowId = "";

    await withTenantContext(tenantAId, async (tx) => {
      const [pendingSub] = await tx
        .insert(eventSubscriptions)
        .values({
          tenantId: tenantAId,
          registeredServiceId: null,
          url: "https://hooks.a.example.invalid/requeue-check",
          eventTypes: ["work_item.created"],
          secretCiphertext: "ciphertext-requeue",
          status: "pending_approval",
          createdBy: "admin-a",
        })
        .returning({ id: eventSubscriptions.id });
      pendingSubId = pendingSub!.id;

      const [held] = await tx
        .insert(eventSubscriptionDeliveries)
        .values({
          tenantId: tenantAId,
          subscriptionId: pendingSubId,
          deliveryId: randomUUID(),
          eventType: "work_item.created",
          workItemId: randomUUID(),
          sequence: 1,
          occurredAt: new Date(),
          data: { event: {} },
          subjectUserIds: [],
          status: "held",
        })
        .returning({ id: eventSubscriptionDeliveries.id });
      heldDeliveryRowId = held!.id;
    });

    // G-4: enableSubscription refuses pending_approval subscriptions.
    await expect(
      enableSubscription(tenantAId, pendingSubId, "admin-a"),
    ).rejects.toMatchObject({ code: "SUBSCRIPTION_PENDING_APPROVAL" });

    // G-3: approveSubscription rejects stale expectedUrl.
    await expect(
      approveSubscription(tenantAId, pendingSubId, "admin-a", {
        expectedUrl: "https://hooks.a.example.invalid/wrong-url",
      }),
    ).rejects.toMatchObject({ code: "SUBSCRIPTION_APPROVAL_STALE" });

    // Approve with matching URL transitions held delivery to queued.
    await approveSubscription(tenantAId, pendingSubId, "admin-a", {
      expectedUrl: "https://hooks.a.example.invalid/requeue-check",
    });

    await withTenantContext(tenantAId, async (tx) => {
      const [del] = await tx
        .select({ status: eventSubscriptionDeliveries.status })
        .from(eventSubscriptionDeliveries)
        .where(eq(eventSubscriptionDeliveries.id, heldDeliveryRowId));
      expect(del?.status).toBe("queued");
    });
  });

  it("scrubs assignee.email and subjectUserIds on held event_subscription_deliveries during user erasure (R9, R14)", async () => {
    const targetUser = `erasure-held-${SUFFIX}`;
    let heldRowId = "";

    await withTenantContext(tenantAId, async (tx) => {
      const [del] = await tx
        .insert(eventSubscriptionDeliveries)
        .values({
          tenantId: tenantAId,
          subscriptionId: subAId,
          deliveryId: randomUUID(),
          eventType: "work_item.assigned",
          workItemId: randomUUID(),
          sequence: 1,
          occurredAt: new Date(),
          data: {
            contractVersion: 1,
            sequence: 1,
            occurredAt: new Date().toISOString(),
            workItem: {
              id: randomUUID(),
              workflowId: randomUUID(),
              state: "open",
              dueDate: null,
            },
            source: null,
            event: {
              assignee: {
                email: "erased-person@example.invalid",
                matched: true,
              },
            },
          },
          subjectUserIds: [targetUser],
          status: "held",
        })
        .returning({ id: eventSubscriptionDeliveries.id });
      heldRowId = del!.id;

      await eraseUserFromTenant(tx, tenantAId, targetUser);

      const [after] = await tx
        .select({
          data: eventSubscriptionDeliveries.data,
          subjectUserIds: eventSubscriptionDeliveries.subjectUserIds,
          status: eventSubscriptionDeliveries.status,
        })
        .from(eventSubscriptionDeliveries)
        .where(eq(eventSubscriptionDeliveries.id, heldRowId));

      expect(after?.status).toBe("held");
      expect(after?.subjectUserIds).toEqual([]);
      expect(
        (
          after?.data as {
            event: { assignee: { email: string | null; matched: boolean } };
          }
        ).event.assignee.email,
      ).toBeNull();
    });
  });
});
