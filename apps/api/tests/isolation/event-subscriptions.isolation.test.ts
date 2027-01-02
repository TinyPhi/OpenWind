/**
 * Real-Postgres tenant isolation, RLS, and FK clearing tests for event
 * subscriptions (#1237, docs/specs/event-subscriptions.md R1, R13).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type * as ConnectorSdk from "@platform/connector-sdk";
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
  disableSubscription,
  enableSubscription,
  upsertServiceSubscription,
} from "../../src/services/event-subscriptions/service.js";
import {
  writeRegisterEntry,
  retireRegisterEntry,
} from "../../src/services/outbound-data-register/service.js";
import { eraseUserFromTenant } from "../../src/services/user-erasure.js";

// The test hosts do not resolve; the egress guard has its own tests.
vi.mock("@platform/connector-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectorSdk>()),
  assertEgressAllowed: vi.fn().mockResolvedValue(undefined),
}));

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

let tenantAId: string;
let tenantBId: string;
let serviceBId: string;
let serviceAId: string;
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

    const [sA] = await db
      .insert(registeredServices)
      .values({
        tenantId: tenantAId,
        name: "Service A",
        contactEmail: "ops@a.example.invalid",
        status: "active",
      })
      .returning({ id: registeredServices.id });
    serviceAId = sA!.id;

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
      .where(inArray(registeredServices.tenantId, [tenantAId, tenantBId]));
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

    const pending = await getAdminSubscription(tenantAId, pendingSubId);

    // G-3: approveSubscription rejects stale expectedUrl.
    await expect(
      approveSubscription(tenantAId, pendingSubId, "admin-a", {
        expectedUrl: "https://hooks.a.example.invalid/wrong-url",
        expectedUpdatedAt: pending.updatedAt,
      }),
    ).rejects.toMatchObject({ code: "SUBSCRIPTION_APPROVAL_STALE" });

    // Approve with matching URL transitions held delivery to queued.
    await approveSubscription(tenantAId, pendingSubId, "admin-a", {
      expectedUrl: "https://hooks.a.example.invalid/requeue-check",
      expectedUpdatedAt: pending.updatedAt,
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

      // M-4: erasure also reaches transition comment in held rows
      const [heldTrans] = await tx
        .insert(eventSubscriptionDeliveries)
        .values({
          tenantId: tenantAId,
          subscriptionId: subAId,
          outboxEventId: randomUUID(),
          deliveryId: randomUUID(),
          eventType: "work_item.transitioned",
          workItemId: randomUUID(),
          sequence: 2,
          occurredAt: new Date(),
          data: {
            contractVersion: 1,
            sequence: 2,
            occurredAt: new Date().toISOString(),
            workItem: {
              id: randomUUID(),
              workflowId: randomUUID(),
              state: "closed",
              dueDate: null,
            },
            source: null,
            event: {
              fromState: "open",
              toState: "closed",
              comment: "Author note mentioning customer",
            },
          },
          subjectUserIds: [targetUser],
          status: "held",
        })
        .returning({ id: eventSubscriptionDeliveries.id });

      await eraseUserFromTenant(tx, tenantAId, targetUser);

      const [afterTrans] = await tx
        .select({
          data: eventSubscriptionDeliveries.data,
          subjectUserIds: eventSubscriptionDeliveries.subjectUserIds,
        })
        .from(eventSubscriptionDeliveries)
        .where(eq(eventSubscriptionDeliveries.id, heldTrans!.id));

      expect(afterTrans?.subjectUserIds).toEqual([]);
      expect(
        (afterTrans?.data as { event: { comment: string | null } }).event
          .comment,
      ).toBeNull();
    });
  });

  describe("approval of a service's subscription (#1817)", () => {
    const APPROVED_URL = "https://hooks.a.example.invalid/approved";
    const NEW_URL = "https://hooks.a.example.invalid/changed";
    const LONG_AGO = new Date("2026-12-01T00:00:00.000Z");

    async function insertServiceSubscription(
      status: "active" | "pending_approval",
    ): Promise<string> {
      return withTenantContext(tenantAId, async (tx) => {
        await tx
          .delete(eventSubscriptions)
          .where(eq(eventSubscriptions.registeredServiceId, serviceAId));
        const [row] = await tx
          .insert(eventSubscriptions)
          .values({
            tenantId: tenantAId,
            registeredServiceId: serviceAId,
            url: APPROVED_URL,
            eventTypes: ["work_item.created"],
            secretCiphertext: "ciphertext-service",
            status,
            approvedBy: status === "active" ? "admin-a" : null,
            approvedAt: status === "active" ? LONG_AGO : null,
            createdBy: `service:${serviceAId}`,
            updatedAt: LONG_AGO,
          })
          .returning({ id: eventSubscriptions.id });
        return row!.id;
      });
    }

    function servicePut(
      url: string,
      eventTypes: string[],
    ): ReturnType<typeof upsertServiceSubscription> {
      return upsertServiceSubscription({
        tenantId: tenantAId,
        serviceId: serviceAId,
        url,
        eventTypes,
      });
    }

    // Commits `change` while `action` is already waiting on, or about to read, the same row.
    async function whileChanging<T>(
      id: string,
      change: Partial<typeof eventSubscriptions.$inferInsert>,
      action: () => Promise<T>,
    ): Promise<PromiseSettledResult<T>> {
      let pending: Promise<PromiseSettledResult<T>[]> | undefined;
      await withTenantContext(tenantAId, async (tx) => {
        await tx
          .update(eventSubscriptions)
          .set({ ...change, updatedAt: new Date() })
          .where(eq(eventSubscriptions.id, id));
        pending = Promise.allSettled([action()]);
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      const [result] = await pending!;
      return result!;
    }

    it.each([
      ["URL", NEW_URL, ["work_item.created"]],
      [
        "personal-data event type",
        APPROVED_URL,
        ["work_item.created", "work_item.assigned"],
      ],
    ])(
      "refuses to enable after a new %s until an admin approves it",
      async (_what, url, eventTypes) => {
        const id = await insertServiceSubscription("active");

        const { subscription } = await servicePut(url, eventTypes);
        expect(subscription).toMatchObject({
          status: "pending_approval",
          approvedAt: null,
          approvedBy: null,
        });

        const disabled = await disableSubscription(tenantAId, id, "admin-a");
        await expect(
          enableSubscription(tenantAId, id, "admin-a"),
        ).rejects.toMatchObject({ code: "SUBSCRIPTION_PENDING_APPROVAL" });

        const approved = await approveSubscription(tenantAId, id, "admin-a", {
          expectedUpdatedAt: disabled.updatedAt,
        });
        expect(approved).toMatchObject({
          status: "active",
          url,
          approvedBy: "admin-a",
        });
      },
    );

    it("keeps the approval when a change needs no new one", async () => {
      await insertServiceSubscription("active");
      const { subscription } = await servicePut(APPROVED_URL, [
        "work_item.created",
        "work_item.sla_breached",
      ]);
      expect(subscription).toMatchObject({
        status: "active",
        approvedAt: LONG_AGO.toISOString(),
        approvedBy: "admin-a",
      });
    });

    it("does not approve a change the admin has not seen", async () => {
      const id = await insertServiceSubscription("pending_approval");
      const seen = await getAdminSubscription(tenantAId, id);
      await servicePut(APPROVED_URL, [
        "work_item.created",
        "work_item.assigned",
      ]);

      await expect(
        approveSubscription(tenantAId, id, "admin-a", {
          expectedUrl: APPROVED_URL,
          expectedUpdatedAt: seen.updatedAt,
        }),
      ).rejects.toMatchObject({ code: "SUBSCRIPTION_APPROVAL_STALE" });
    });

    it("does not approve a URL that changes during the approval", async () => {
      const id = await insertServiceSubscription("pending_approval");
      const seen = await getAdminSubscription(tenantAId, id);

      const result = await whileChanging(id, { url: NEW_URL }, () =>
        approveSubscription(tenantAId, id, "admin-a", {
          expectedUrl: APPROVED_URL,
          expectedUpdatedAt: seen.updatedAt,
        }),
      );

      expect(result).toMatchObject({
        status: "rejected",
        reason: { code: "SUBSCRIPTION_APPROVAL_STALE" },
      });
    });

    it("does not enable a URL that loses its approval at the same moment", async () => {
      const id = await insertServiceSubscription("active");

      const result = await whileChanging(
        id,
        {
          url: NEW_URL,
          status: "pending_approval",
          approvedAt: null,
          approvedBy: null,
        },
        () => enableSubscription(tenantAId, id, "admin-a"),
      );

      expect(result).toMatchObject({
        status: "rejected",
        reason: { code: "SUBSCRIPTION_PENDING_APPROVAL" },
      });
    });

    it("does not let a service update undo an admin's disable made at the same moment", async () => {
      const id = await insertServiceSubscription("active");

      const result = await whileChanging(id, { status: "disabled" }, () =>
        servicePut(APPROVED_URL, [
          "work_item.created",
          "work_item.sla_breached",
        ]),
      );

      expect(result).toMatchObject({
        status: "rejected",
        reason: { code: "SUBSCRIPTION_DISABLED_BY_ADMIN" },
      });
      expect((await getAdminSubscription(tenantAId, id)).status).toBe(
        "disabled",
      );
    });

    it("requires re-approval when adding work_item.transitioned (free_text_note, M-2)", async () => {
      await insertServiceSubscription("active");

      const updated = await servicePut(APPROVED_URL, [
        "work_item.created",
        "work_item.transitioned",
      ]);

      expect(updated.subscription.status).toBe("pending_approval");
    });
  });
});
