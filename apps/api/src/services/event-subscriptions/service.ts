import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  withTenantContext,
  eventSubscriptions,
  eventSubscriptionDeliveries,
  eventSubscriptionAttempts,
  registeredServices,
  workflows,
  notifications,
  notificationRecipients,
  tenants,
  categoriesForEventTypes,
  type EventSubscriptionStatus,
} from "@platform/db";
import { listUserIdsWithRole } from "@platform/auth";
import {
  assertEgressAllowed,
  validateSubscriptionUrlSyntax,
} from "@platform/connector-sdk";
import { encryptCredential } from "@platform/secrets";
import { checkRateLimit, getRedis } from "@platform/redis";
import { writeAuditEntry } from "@platform/audit";
import { env } from "@platform/config";
import { logger } from "@platform/logger";
import {
  writeRegisterEntry,
  versionRegisterEntry,
  retireRegisterEntry,
} from "../outbound-data-register/service.js";
import { enqueueEventSubscriptionDelivery } from "../../lib/event-subscription-queue.js";

export const PUBLIC_EVENT_TYPES = [
  "work_item.created",
  "work_item.assigned",
  "work_item.transitioned",
  "work_item.sla_breached",
] as const;

export const SUPPORTED_CONTRACT_VERSIONS = [1] as const;
export const MAX_ADMIN_SUBSCRIPTIONS_PER_TENANT = 10;
export const SECRET_ROTATION_GRACE_MS = 24 * 60 * 60 * 1000;
export const TEST_DELIVERY_RATE_LIMIT = 5;
export const TEST_DELIVERY_WINDOW_SECONDS = 3_600;

export type EventSubscriptionErrorCode =
  | "SUBSCRIPTION_URL_BLOCKED"
  | "EVENT_TYPE_UNKNOWN"
  | "CONTRACT_VERSION_UNSUPPORTED"
  | "SUBSCRIPTION_LIMIT_REACHED"
  | "SUBSCRIPTION_DISABLED_BY_ADMIN"
  | "SUBSCRIPTION_APPROVAL_STALE"
  | "SUBSCRIPTION_PENDING_APPROVAL"
  | "SUBSCRIPTION_NOT_FOUND"
  | "WORKFLOW_NOT_FOUND"
  | "REGISTERED_SERVICE_NOT_FOUND"
  | "TEST_RATE_LIMITED";

export class EventSubscriptionError extends Error {
  public readonly code: EventSubscriptionErrorCode;
  public readonly details?: Record<string, unknown> | undefined;

  constructor(
    code: EventSubscriptionErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "EventSubscriptionError";
    this.code = code;
    this.details = details;
  }
}

export interface EventSubscriptionView {
  id: string;
  tenantId: string;
  registeredServiceId: string | null;
  url: string;
  eventTypes: string[];
  workflowIds: string[] | null;
  deletedWorkflowIds: string[];
  contractVersion: number;
  status: EventSubscriptionStatus;
  statusReason: string | null;
  statusChangedAt: string | null;
  statusChangedBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

type SubscriptionRow = typeof eventSubscriptions.$inferSelect;

function sanitizeUrlForAudit(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "[invalid-url]";
  }
}

function generateSigningSecret(): string {
  return randomBytes(32).toString("hex");
}

function assertValidEventTypes(eventTypes: readonly string[]): void {
  if (eventTypes.length === 0) {
    throw new EventSubscriptionError(
      "EVENT_TYPE_UNKNOWN",
      "At least one event type is required",
    );
  }
  const allowed = new Set<string>(PUBLIC_EVENT_TYPES);
  for (const t of eventTypes) {
    if (!allowed.has(t)) {
      throw new EventSubscriptionError(
        "EVENT_TYPE_UNKNOWN",
        `Unknown event type: ${t}`,
        { eventType: t },
      );
    }
  }
}

function assertValidContractVersion(version: number): void {
  if (!(SUPPORTED_CONTRACT_VERSIONS as readonly number[]).includes(version)) {
    throw new EventSubscriptionError(
      "CONTRACT_VERSION_UNSUPPORTED",
      `Unsupported contractVersion ${version}; supported: ${SUPPORTED_CONTRACT_VERSIONS.join(", ")}`,
      { supportedVersions: SUPPORTED_CONTRACT_VERSIONS },
    );
  }
}

async function assertValidSubscriptionUrl(
  tenantId: string,
  rawUrl: string,
  subscriptionId?: string,
): Promise<void> {
  const syntax = validateSubscriptionUrlSyntax(rawUrl);
  if (!syntax.ok) {
    logger.warn(
      { tenantId, subscriptionId, reason: syntax.reason },
      "event-subscription: URL rejected by syntax check",
    );
    throw new EventSubscriptionError(
      "SUBSCRIPTION_URL_BLOCKED",
      "Subscription URL is not allowed",
    );
  }

  try {
    await assertEgressAllowed(rawUrl, {
      extraBlockedCidrs: env.SSRF_BLOCK_CIDRS,
    });
  } catch (err) {
    logger.warn(
      {
        tenantId,
        subscriptionId,
        host: syntax.hostname,
        err: err instanceof Error ? err.message : String(err),
      },
      "event-subscription: URL blocked by egress check",
    );
    throw new EventSubscriptionError(
      "SUBSCRIPTION_URL_BLOCKED",
      "Subscription URL is not allowed",
    );
  }
}

async function assertValidWorkflowIds(
  tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  tenantId: string,
  workflowIds: readonly string[],
): Promise<void> {
  if (workflowIds.length === 0) return;
  const unique = [...new Set(workflowIds)];
  const found = await tx
    .select({ id: workflows.id })
    .from(workflows)
    .where(
      and(eq(workflows.tenantId, tenantId), inArray(workflows.id, unique)),
    );
  if (found.length !== unique.length) {
    throw new EventSubscriptionError(
      "WORKFLOW_NOT_FOUND",
      "One or more workflow IDs do not exist in this tenant",
    );
  }
}

async function toSubscriptionView(
  tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  tenantId: string,
  row: SubscriptionRow,
): Promise<EventSubscriptionView> {
  let deletedWorkflowIds: string[] = [];
  if (row.workflowIds && row.workflowIds.length > 0) {
    const existing = await tx
      .select({ id: workflows.id })
      .from(workflows)
      .where(
        and(
          eq(workflows.tenantId, tenantId),
          inArray(workflows.id, row.workflowIds),
        ),
      );
    const existingSet = new Set(existing.map((w) => w.id));
    deletedWorkflowIds = row.workflowIds.filter((id) => !existingSet.has(id));
  }

  return {
    id: row.id,
    tenantId: row.tenantId,
    registeredServiceId: row.registeredServiceId,
    url: row.url,
    eventTypes: row.eventTypes,
    workflowIds: row.workflowIds,
    deletedWorkflowIds,
    contractVersion: row.contractVersion,
    status: row.status,
    statusReason: row.statusReason,
    statusChangedAt: row.statusChangedAt
      ? row.statusChangedAt.toISOString()
      : null,
    statusChangedBy: row.statusChangedBy,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function queueHeldDeliveries(
  tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  tenantId: string,
  subscriptionId: string,
): Promise<Array<{ deliveryRowId: string; deliveryId: string }>> {
  const held = await tx
    .select({
      id: eventSubscriptionDeliveries.id,
      deliveryId: eventSubscriptionDeliveries.deliveryId,
    })
    .from(eventSubscriptionDeliveries)
    .where(
      and(
        eq(eventSubscriptionDeliveries.tenantId, tenantId),
        eq(eventSubscriptionDeliveries.subscriptionId, subscriptionId),
        eq(eventSubscriptionDeliveries.status, "held"),
      ),
    )
    .orderBy(
      eventSubscriptionDeliveries.workItemId,
      eventSubscriptionDeliveries.sequence,
    );

  if (held.length === 0) return [];

  await tx
    .update(eventSubscriptionDeliveries)
    .set({ status: "queued" })
    .where(
      and(
        eq(eventSubscriptionDeliveries.tenantId, tenantId),
        inArray(
          eventSubscriptionDeliveries.id,
          held.map((h) => h.id),
        ),
      ),
    );

  return held.map((h) => ({ deliveryRowId: h.id, deliveryId: h.deliveryId }));
}

async function notifyTenantAdminsPendingApproval(
  tx: Parameters<Parameters<typeof withTenantContext>[1]>[0],
  tenantId: string,
  subscriptionId: string,
  rawUrl: string,
): Promise<void> {
  const [marked] = await tx
    .update(eventSubscriptions)
    .set({ approvalNotifiedAt: new Date() })
    .where(
      and(
        eq(eventSubscriptions.tenantId, tenantId),
        eq(eventSubscriptions.id, subscriptionId),
        isNull(eventSubscriptions.approvalNotifiedAt),
      ),
    )
    .returning({ id: eventSubscriptions.id });
  if (!marked) return;

  const [tenantRow] = await tx
    .select({ zitadelOrgId: tenants.zitadelOrgId })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!tenantRow?.zitadelOrgId) return;

  let adminIds: Set<string>;
  try {
    adminIds = await listUserIdsWithRole(tenantRow.zitadelOrgId, "admin");
  } catch (err) {
    logger.warn(
      { tenantId, subscriptionId, err: String(err) },
      "event-subscription: could not list tenant admins for approval notification",
    );
    return;
  }
  if (adminIds.size === 0) return;

  const host = (() => {
    try {
      return new URL(rawUrl).hostname;
    } catch {
      return "unknown";
    }
  })();

  const [notif] = await tx
    .insert(notifications)
    .values({
      tenantId,
      type: "system.error",
      title: "Event subscription awaiting approval",
      body: `A service registered a webhook subscription to ${host} that requires admin approval.`,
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
}

export async function createAdminSubscription(params: {
  tenantId: string;
  actorId: string;
  url: string;
  eventTypes: string[];
  workflowIds?: string[] | null | undefined;
  contractVersion?: number | undefined;
  registeredServiceId?: string | null | undefined;
}): Promise<{ subscription: EventSubscriptionView; secret: string }> {
  const contractVersion = params.contractVersion ?? 1;
  assertValidEventTypes(params.eventTypes);
  assertValidContractVersion(contractVersion);
  await assertValidSubscriptionUrl(params.tenantId, params.url);

  const uniqueEventTypes = [...new Set(params.eventTypes)];
  const workflowIds = params.workflowIds ?? null;
  if (params.registeredServiceId && workflowIds !== null) {
    throw new EventSubscriptionError(
      "WORKFLOW_NOT_FOUND",
      "workflowIds may only be set on admin subscriptions without a registeredServiceId",
    );
  }

  const secret = generateSigningSecret();
  const secretCiphertext = await encryptCredential(params.tenantId, secret);

  const view = await withTenantContext(params.tenantId, async (tx) => {
    let recipientName = "admin subscription";

    if (params.registeredServiceId) {
      const [svc] = await tx
        .select({ id: registeredServices.id, name: registeredServices.name })
        .from(registeredServices)
        .where(
          and(
            eq(registeredServices.tenantId, params.tenantId),
            eq(registeredServices.id, params.registeredServiceId),
          ),
        )
        .limit(1);
      if (!svc) {
        throw new EventSubscriptionError(
          "REGISTERED_SERVICE_NOT_FOUND",
          "Registered service not found in this tenant",
        );
      }
      recipientName = svc.name;

      const [existing] = await tx
        .select({ id: eventSubscriptions.id })
        .from(eventSubscriptions)
        .where(
          and(
            eq(eventSubscriptions.tenantId, params.tenantId),
            eq(
              eventSubscriptions.registeredServiceId,
              params.registeredServiceId,
            ),
          ),
        )
        .limit(1);
      if (existing) {
        throw new EventSubscriptionError(
          "SUBSCRIPTION_LIMIT_REACHED",
          "This registered service already has an event subscription",
        );
      }
    } else {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('event_subscriptions:' || ${params.tenantId}))`,
      );
      const countRows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(eventSubscriptions)
        .where(
          and(
            eq(eventSubscriptions.tenantId, params.tenantId),
            isNull(eventSubscriptions.registeredServiceId),
          ),
        );
      const count = countRows[0]?.count ?? 0;
      if (count >= MAX_ADMIN_SUBSCRIPTIONS_PER_TENANT) {
        throw new EventSubscriptionError(
          "SUBSCRIPTION_LIMIT_REACHED",
          `Tenant has reached the maximum of ${MAX_ADMIN_SUBSCRIPTIONS_PER_TENANT} admin event subscriptions`,
        );
      }
    }

    if (workflowIds && workflowIds.length > 0) {
      await assertValidWorkflowIds(tx, params.tenantId, workflowIds);
    }

    const now = new Date();
    const [created] = await tx
      .insert(eventSubscriptions)
      .values({
        tenantId: params.tenantId,
        registeredServiceId: params.registeredServiceId ?? null,
        url: params.url,
        eventTypes: uniqueEventTypes,
        workflowIds: workflowIds ? [...new Set(workflowIds)] : null,
        contractVersion,
        secretCiphertext,
        status: "active",
        approvedBy: params.actorId,
        approvedAt: now,
        createdBy: params.actorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!created) {
      throw new Error("Failed to insert event subscription");
    }

    const categories = categoriesForEventTypes(uniqueEventTypes);
    if (categories.length > 0) {
      await writeRegisterEntry(tx, {
        tenantId: params.tenantId,
        flowKind: "event_subscription",
        flowId: created.id,
        eventSubscriptionId: created.id,
        registeredServiceId: created.registeredServiceId,
        recipientName,
        recipientHosts: [params.url],
        categories,
        actorId: params.actorId,
        actorKind: "user",
      });
    }

    await writeAuditEntry(tx, {
      tenantId: params.tenantId,
      actorId: params.actorId,
      actorType: "user",
      resourceType: "event_subscription",
      resourceId: created.id,
      action: "event_subscription.created",
      metadata: {
        url: sanitizeUrlForAudit(params.url),
        eventTypes: uniqueEventTypes,
        registeredServiceId: created.registeredServiceId,
      },
    });

    return toSubscriptionView(tx, params.tenantId, created);
  });

  return { subscription: view, secret };
}

export async function listAdminSubscriptions(
  tenantId: string,
): Promise<EventSubscriptionView[]> {
  return withTenantContext(tenantId, async (tx) => {
    const rows = await tx
      .select()
      .from(eventSubscriptions)
      .where(eq(eventSubscriptions.tenantId, tenantId))
      .orderBy(desc(eventSubscriptions.createdAt));
    return Promise.all(rows.map((r) => toSubscriptionView(tx, tenantId, r)));
  });
}

export async function getAdminSubscription(
  tenantId: string,
  id: string,
): Promise<EventSubscriptionView> {
  return withTenantContext(tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, id),
        ),
      )
      .limit(1);
    if (!row) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }
    return toSubscriptionView(tx, tenantId, row);
  });
}

export async function updateAdminSubscription(params: {
  tenantId: string;
  id: string;
  actorId: string;
  url?: string | undefined;
  eventTypes?: string[] | undefined;
  workflowIds?: string[] | null | undefined;
  contractVersion?: number | undefined;
}): Promise<EventSubscriptionView> {
  if (params.eventTypes !== undefined) {
    assertValidEventTypes(params.eventTypes);
  }
  if (params.contractVersion !== undefined) {
    assertValidContractVersion(params.contractVersion);
  }
  if (params.url !== undefined) {
    await assertValidSubscriptionUrl(params.tenantId, params.url, params.id);
  }

  return withTenantContext(params.tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, params.tenantId),
          eq(eventSubscriptions.id, params.id),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    if (params.workflowIds !== undefined) {
      if (existing.registeredServiceId && params.workflowIds !== null) {
        throw new EventSubscriptionError(
          "WORKFLOW_NOT_FOUND",
          "workflowIds may only be set on admin subscriptions",
        );
      }
      if (params.workflowIds && params.workflowIds.length > 0) {
        await assertValidWorkflowIds(tx, params.tenantId, params.workflowIds);
      }
    }

    const nextUrl = params.url ?? existing.url;
    const nextEventTypes = params.eventTypes
      ? [...new Set(params.eventTypes)]
      : existing.eventTypes;
    const nextWorkflowIds =
      params.workflowIds !== undefined
        ? params.workflowIds
          ? [...new Set(params.workflowIds)]
          : null
        : existing.workflowIds;
    const nextContractVersion =
      params.contractVersion ?? existing.contractVersion;

    const [updated] = await tx
      .update(eventSubscriptions)
      .set({
        url: nextUrl,
        eventTypes: nextEventTypes,
        workflowIds: nextWorkflowIds,
        contractVersion: nextContractVersion,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(eventSubscriptions.tenantId, params.tenantId),
          eq(eventSubscriptions.id, params.id),
        ),
      )
      .returning();
    if (!updated) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    let recipientName = "admin subscription";
    if (existing.registeredServiceId) {
      const [svc] = await tx
        .select({ name: registeredServices.name })
        .from(registeredServices)
        .where(
          and(
            eq(registeredServices.tenantId, params.tenantId),
            eq(registeredServices.id, existing.registeredServiceId),
          ),
        )
        .limit(1);
      if (svc) recipientName = svc.name;
    }

    const prevCategories = categoriesForEventTypes(existing.eventTypes);
    const nextCategories = categoriesForEventTypes(nextEventTypes);
    if (prevCategories.length === 0 && nextCategories.length > 0) {
      await writeRegisterEntry(tx, {
        tenantId: params.tenantId,
        flowKind: "event_subscription",
        flowId: existing.id,
        eventSubscriptionId: existing.id,
        registeredServiceId: existing.registeredServiceId,
        recipientName,
        recipientHosts: [nextUrl],
        categories: nextCategories,
        actorId: params.actorId,
        actorKind: "user",
      });
    } else if (prevCategories.length > 0 && nextCategories.length === 0) {
      await retireRegisterEntry(tx, {
        tenantId: params.tenantId,
        flowKind: "event_subscription",
        flowId: existing.id,
        actorId: params.actorId,
        actorKind: "user",
        reason: "no_personal_data",
      });
    } else if (
      nextCategories.length > 0 &&
      (nextUrl !== existing.url ||
        nextCategories.join(",") !== prevCategories.join(","))
    ) {
      await versionRegisterEntry(tx, {
        tenantId: params.tenantId,
        flowKind: "event_subscription",
        flowId: existing.id,
        eventSubscriptionId: existing.id,
        registeredServiceId: existing.registeredServiceId,
        recipientName,
        recipientHosts: [nextUrl],
        categories: nextCategories,
        actorId: params.actorId,
        actorKind: "user",
      });
    }

    await writeAuditEntry(tx, {
      tenantId: params.tenantId,
      actorId: params.actorId,
      actorType: "user",
      resourceType: "event_subscription",
      resourceId: existing.id,
      action: "event_subscription.updated",
      metadata: {
        url: sanitizeUrlForAudit(nextUrl),
        eventTypes: nextEventTypes,
      },
    });

    return toSubscriptionView(tx, params.tenantId, updated);
  });
}

export async function approveSubscription(
  tenantId: string,
  id: string,
  actorId: string,
  expected: {
    expectedUrl?: string | undefined;
    expectedUpdatedAt: string;
  },
): Promise<EventSubscriptionView> {
  const { view, toQueue } = await withTenantContext(tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, id),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }
    if (
      expected.expectedUrl !== undefined &&
      existing.url !== expected.expectedUrl
    ) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_APPROVAL_STALE",
        "Subscription URL changed before approval; reload and confirm the new URL",
      );
    }
    if (
      existing.updatedAt.toISOString() !==
      new Date(expected.expectedUpdatedAt).toISOString()
    ) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_APPROVAL_STALE",
        "Subscription was modified before approval; reload and confirm the current configuration",
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(eventSubscriptions)
      .set({
        status: "active",
        statusReason: null,
        statusChangedAt: now,
        statusChangedBy: actorId,
        approvedBy: actorId,
        approvedAt: now,
        approvalNotifiedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, id),
        ),
      )
      .returning();
    if (!updated) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    const categories = categoriesForEventTypes(updated.eventTypes);
    if (categories.length > 0) {
      let recipientName = "admin subscription";
      if (updated.registeredServiceId) {
        const [svc] = await tx
          .select({ name: registeredServices.name })
          .from(registeredServices)
          .where(
            and(
              eq(registeredServices.tenantId, tenantId),
              eq(registeredServices.id, updated.registeredServiceId),
            ),
          )
          .limit(1);
        if (svc) recipientName = svc.name;
      }
      try {
        await versionRegisterEntry(tx, {
          tenantId,
          flowKind: "event_subscription",
          flowId: updated.id,
          eventSubscriptionId: updated.id,
          registeredServiceId: updated.registeredServiceId,
          recipientName,
          recipientHosts: [updated.url],
          categories,
          actorId,
          actorKind: "user",
        });
      } catch (err) {
        // No active register entry yet -> create the first one.
        if (
          err instanceof Error &&
          err.name === "DataRegisterError" &&
          (err as { code?: string }).code === "ENTRY_NOT_FOUND"
        ) {
          await writeRegisterEntry(tx, {
            tenantId,
            flowKind: "event_subscription",
            flowId: updated.id,
            eventSubscriptionId: updated.id,
            registeredServiceId: updated.registeredServiceId,
            recipientName,
            recipientHosts: [updated.url],
            categories,
            actorId,
            actorKind: "user",
          });
        } else {
          throw err;
        }
      }
    }

    const held = await queueHeldDeliveries(tx, tenantId, id);

    await writeAuditEntry(tx, {
      tenantId,
      actorId,
      actorType: "user",
      resourceType: "event_subscription",
      resourceId: id,
      action: "event_subscription.approved",
      metadata: {
        url: sanitizeUrlForAudit(updated.url),
        queuedHeldCount: held.length,
      },
    });

    return {
      view: await toSubscriptionView(tx, tenantId, updated),
      toQueue: held,
    };
  });

  await Promise.all(
    toQueue.map((item) =>
      enqueueEventSubscriptionDelivery(
        {
          tenantId,
          deliveryRowId: item.deliveryRowId,
          subscriptionId: id,
          deliveryId: item.deliveryId,
        },
        { requeue: true },
      ),
    ),
  );

  return view;
}

export async function disableSubscription(
  tenantId: string,
  id: string,
  actorId: string,
  reason?: string,
): Promise<EventSubscriptionView> {
  return withTenantContext(tenantId, async (tx) => {
    const now = new Date();
    const [updated] = await tx
      .update(eventSubscriptions)
      .set({
        status: "disabled",
        statusReason: reason ?? "disabled_by_admin",
        statusChangedAt: now,
        statusChangedBy: actorId,
        updatedAt: now,
      })
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, id),
        ),
      )
      .returning();
    if (!updated) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    await writeAuditEntry(tx, {
      tenantId,
      actorId,
      actorType: "user",
      resourceType: "event_subscription",
      resourceId: id,
      action: "event_subscription.disabled",
      metadata: { reason: updated.statusReason },
    });

    return toSubscriptionView(tx, tenantId, updated);
  });
}

export async function enableSubscription(
  tenantId: string,
  id: string,
  actorId: string,
): Promise<EventSubscriptionView> {
  const { view, toQueue } = await withTenantContext(tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, id),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }
    if (
      existing.status === "pending_approval" ||
      existing.approvedAt === null
    ) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_PENDING_APPROVAL",
        "Pending subscriptions must be approved before enabling",
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(eventSubscriptions)
      .set({
        status: "active",
        statusReason: null,
        statusChangedAt: now,
        statusChangedBy: actorId,
        pausedNotifiedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, id),
        ),
      )
      .returning();
    if (!updated) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    const held = await queueHeldDeliveries(tx, tenantId, id);

    await writeAuditEntry(tx, {
      tenantId,
      actorId,
      actorType: "user",
      resourceType: "event_subscription",
      resourceId: id,
      action: "event_subscription.enabled",
      metadata: { queuedHeldCount: held.length },
    });

    return {
      view: await toSubscriptionView(tx, tenantId, updated),
      toQueue: held,
    };
  });

  await Promise.all(
    toQueue.map((item) =>
      enqueueEventSubscriptionDelivery(
        {
          tenantId,
          deliveryRowId: item.deliveryRowId,
          subscriptionId: id,
          deliveryId: item.deliveryId,
        },
        { requeue: true },
      ),
    ),
  );

  return view;
}

export async function rotateSubscriptionSecret(params: {
  tenantId: string;
  id: string;
  actorId: string;
  actorType: "user" | "service";
}): Promise<{ subscription: EventSubscriptionView; secret: string }> {
  const newSecret = generateSigningSecret();
  const newCiphertext = await encryptCredential(params.tenantId, newSecret);
  const expiresAt = new Date(Date.now() + SECRET_ROTATION_GRACE_MS);

  const view = await withTenantContext(params.tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, params.tenantId),
          eq(eventSubscriptions.id, params.id),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    const [updated] = await tx
      .update(eventSubscriptions)
      .set({
        previousSecretCiphertext: existing.secretCiphertext,
        previousSecretExpiresAt: expiresAt,
        secretCiphertext: newCiphertext,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(eventSubscriptions.tenantId, params.tenantId),
          eq(eventSubscriptions.id, params.id),
        ),
      )
      .returning();
    if (!updated) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    await writeAuditEntry(tx, {
      tenantId: params.tenantId,
      actorId: params.actorId,
      actorType: params.actorType,
      resourceType: "event_subscription",
      resourceId: params.id,
      action: "event_subscription.secret_rotated",
      metadata: {
        previousSecretExpiresAt: expiresAt.toISOString(),
      },
    });

    return toSubscriptionView(tx, params.tenantId, updated);
  });

  return { subscription: view, secret: newSecret };
}

export async function deleteSubscription(params: {
  tenantId: string;
  id: string;
  actorId: string;
  actorType: "user" | "service";
}): Promise<void> {
  await withTenantContext(params.tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, params.tenantId),
          eq(eventSubscriptions.id, params.id),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    if (params.actorType === "service" && existing.status === "disabled") {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_DISABLED_BY_ADMIN",
        "Subscription was disabled by an administrator and cannot be deleted by the service",
      );
    }

    const heldOrQueuedRows = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(eventSubscriptionDeliveries)
      .where(
        and(
          eq(eventSubscriptionDeliveries.tenantId, params.tenantId),
          eq(eventSubscriptionDeliveries.subscriptionId, params.id),
          inArray(eventSubscriptionDeliveries.status, ["held", "queued"]),
        ),
      );
    const heldOrQueuedCount = heldOrQueuedRows[0]?.count ?? 0;

    await retireRegisterEntry(tx, {
      tenantId: params.tenantId,
      flowKind: "event_subscription",
      flowId: params.id,
      actorId: params.actorId,
      actorKind: params.actorType,
      reason: "flow_deleted",
    });

    await tx
      .delete(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, params.tenantId),
          eq(eventSubscriptions.id, params.id),
        ),
      );

    await writeAuditEntry(tx, {
      tenantId: params.tenantId,
      actorId: params.actorId,
      actorType: params.actorType,
      resourceType: "event_subscription",
      resourceId: params.id,
      action: "event_subscription.deleted",
      metadata: {
        heldOrQueuedCount,
        registeredServiceId: existing.registeredServiceId,
      },
    });
  });
}

export async function enqueueTestDelivery(
  tenantId: string,
  id: string,
  actorId: string,
): Promise<{ deliveryId: string }> {
  const rl = await checkRateLimit(
    getRedis(),
    `rl:esub-test:${id}`,
    TEST_DELIVERY_RATE_LIMIT,
    TEST_DELIVERY_WINDOW_SECONDS,
  );
  if (!rl.allowed) {
    throw new EventSubscriptionError(
      "TEST_RATE_LIMITED",
      "Test delivery rate limit exceeded (max 5 per hour)",
    );
  }

  const deliveryId = randomUUID();
  const now = new Date();

  const deliveryRowId = await withTenantContext(tenantId, async (tx) => {
    const [sub] = await tx
      .select({
        id: eventSubscriptions.id,
        contractVersion: eventSubscriptions.contractVersion,
      })
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, id),
        ),
      )
      .limit(1);
    if (!sub) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    const [row] = await tx
      .insert(eventSubscriptionDeliveries)
      .values({
        tenantId,
        subscriptionId: id,
        deliveryId,
        eventType: "subscription.test",
        workItemId: null,
        sequence: 0,
        occurredAt: now,
        data: {
          contractVersion: sub.contractVersion,
          sequence: 0,
          occurredAt: now.toISOString(),
          workItem: null,
          source: null,
          event: {},
        },
        subjectUserIds: [],
        status: "queued",
      })
      .returning({ id: eventSubscriptionDeliveries.id });
    if (!row) {
      throw new Error("Failed to insert test delivery row");
    }

    await writeAuditEntry(tx, {
      tenantId,
      actorId,
      actorType: "user",
      resourceType: "event_subscription",
      resourceId: id,
      action: "event_subscription.tested",
      metadata: { deliveryId },
    });

    return row.id;
  });

  await enqueueEventSubscriptionDelivery({
    tenantId,
    deliveryRowId,
    subscriptionId: id,
    deliveryId,
  });

  return { deliveryId };
}

export interface DeliveryListItem {
  id: string;
  deliveryId: string;
  eventType: string;
  workItemId: string | null;
  sequence: number;
  occurredAt: string;
  status: string;
  deliveredAt: string | null;
  createdAt: string;
  attempts: Array<{
    attemptNumber: number;
    status: string;
    httpStatus: number | null;
    latencyMs: number | null;
    errorCategory: string | null;
    nextRetryAt: string | null;
    createdAt: string;
  }>;
}

export async function listSubscriptionDeliveries(
  tenantId: string,
  subscriptionId: string,
  limit = 50,
): Promise<DeliveryListItem[]> {
  return withTenantContext(tenantId, async (tx) => {
    const [sub] = await tx
      .select({ id: eventSubscriptions.id })
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.id, subscriptionId),
        ),
      )
      .limit(1);
    if (!sub) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    const deliveries = await tx
      .select({
        id: eventSubscriptionDeliveries.id,
        deliveryId: eventSubscriptionDeliveries.deliveryId,
        eventType: eventSubscriptionDeliveries.eventType,
        workItemId: eventSubscriptionDeliveries.workItemId,
        sequence: eventSubscriptionDeliveries.sequence,
        occurredAt: eventSubscriptionDeliveries.occurredAt,
        status: eventSubscriptionDeliveries.status,
        deliveredAt: eventSubscriptionDeliveries.deliveredAt,
        createdAt: eventSubscriptionDeliveries.createdAt,
      })
      .from(eventSubscriptionDeliveries)
      .where(
        and(
          eq(eventSubscriptionDeliveries.tenantId, tenantId),
          eq(eventSubscriptionDeliveries.subscriptionId, subscriptionId),
        ),
      )
      .orderBy(desc(eventSubscriptionDeliveries.createdAt))
      .limit(limit);

    if (deliveries.length === 0) return [];

    const attempts = await tx
      .select({
        deliveryRowId: eventSubscriptionAttempts.deliveryRowId,
        attemptNumber: eventSubscriptionAttempts.attemptNumber,
        status: eventSubscriptionAttempts.status,
        httpStatus: eventSubscriptionAttempts.httpStatus,
        latencyMs: eventSubscriptionAttempts.latencyMs,
        errorCategory: eventSubscriptionAttempts.errorCategory,
        nextRetryAt: eventSubscriptionAttempts.nextRetryAt,
        createdAt: eventSubscriptionAttempts.createdAt,
      })
      .from(eventSubscriptionAttempts)
      .where(
        and(
          eq(eventSubscriptionAttempts.tenantId, tenantId),
          inArray(
            eventSubscriptionAttempts.deliveryRowId,
            deliveries.map((d) => d.id),
          ),
        ),
      )
      .orderBy(eventSubscriptionAttempts.attemptNumber);

    const attemptsByDelivery = new Map<string, DeliveryListItem["attempts"]>();
    for (const a of attempts) {
      const list = attemptsByDelivery.get(a.deliveryRowId) ?? [];
      list.push({
        attemptNumber: a.attemptNumber,
        status: a.status,
        httpStatus: a.httpStatus,
        latencyMs: a.latencyMs,
        errorCategory: a.errorCategory,
        nextRetryAt: a.nextRetryAt ? a.nextRetryAt.toISOString() : null,
        createdAt: a.createdAt.toISOString(),
      });
      attemptsByDelivery.set(a.deliveryRowId, list);
    }

    return deliveries.map((d) => ({
      id: d.id,
      deliveryId: d.deliveryId,
      eventType: d.eventType,
      workItemId: d.workItemId,
      sequence: d.sequence,
      occurredAt: d.occurredAt.toISOString(),
      status: d.status,
      deliveredAt: d.deliveredAt ? d.deliveredAt.toISOString() : null,
      createdAt: d.createdAt.toISOString(),
      attempts: attemptsByDelivery.get(d.id) ?? [],
    }));
  });
}

export async function getServiceSubscription(
  tenantId: string,
  serviceId: string,
): Promise<EventSubscriptionView> {
  return withTenantContext(tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, tenantId),
          eq(eventSubscriptions.registeredServiceId, serviceId),
        ),
      )
      .limit(1);
    if (!row) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }
    return toSubscriptionView(tx, tenantId, row);
  });
}

export async function upsertServiceSubscription(params: {
  tenantId: string;
  serviceId: string;
  url: string;
  eventTypes: string[];
  contractVersion?: number | undefined;
}): Promise<{
  created: boolean;
  subscription: EventSubscriptionView;
  secret?: string;
}> {
  const contractVersion = params.contractVersion ?? 1;
  assertValidEventTypes(params.eventTypes);
  assertValidContractVersion(contractVersion);
  await assertValidSubscriptionUrl(params.tenantId, params.url);

  const uniqueEventTypes = [...new Set(params.eventTypes)];
  const actorId = `service:${params.serviceId}`;

  return withTenantContext(params.tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(eventSubscriptions)
      .where(
        and(
          eq(eventSubscriptions.tenantId, params.tenantId),
          eq(eventSubscriptions.registeredServiceId, params.serviceId),
        ),
      )
      .limit(1)
      .for("update");

    if (!existing) {
      const secret = generateSigningSecret();
      const secretCiphertext = await encryptCredential(params.tenantId, secret);
      const now = new Date();
      const [created] = await tx
        .insert(eventSubscriptions)
        .values({
          tenantId: params.tenantId,
          registeredServiceId: params.serviceId,
          url: params.url,
          eventTypes: uniqueEventTypes,
          workflowIds: null,
          contractVersion,
          secretCiphertext,
          status: "pending_approval",
          createdBy: actorId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!created) {
        throw new Error("Failed to insert service event subscription");
      }

      await notifyTenantAdminsPendingApproval(
        tx,
        params.tenantId,
        created.id,
        params.url,
      );

      await writeAuditEntry(tx, {
        tenantId: params.tenantId,
        actorId,
        actorType: "service",
        resourceType: "event_subscription",
        resourceId: created.id,
        action: "event_subscription.created",
        metadata: {
          url: sanitizeUrlForAudit(params.url),
          eventTypes: uniqueEventTypes,
          registeredServiceId: params.serviceId,
        },
      });

      return {
        created: true,
        subscription: await toSubscriptionView(tx, params.tenantId, created),
        secret,
      };
    }

    if (existing.status === "disabled") {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_DISABLED_BY_ADMIN",
        "Subscription was disabled by an administrator",
      );
    }

    const urlChanged = params.url !== existing.url;
    const prevCategories = new Set(
      categoriesForEventTypes(existing.eventTypes),
    );
    const nextCategories = categoriesForEventTypes(uniqueEventTypes);
    // By event type, not category: created and assigned share a category, but only assigned
    // sends the assignee's email (spec R3).
    const addedPersonalData =
      categoriesForEventTypes(
        uniqueEventTypes.filter((t) => !existing.eventTypes.includes(t)),
      ).length > 0;

    const needsReapproval = urlChanged || addedPersonalData;
    const nextStatus: EventSubscriptionStatus = needsReapproval
      ? "pending_approval"
      : existing.status;

    const [updated] = await tx
      .update(eventSubscriptions)
      .set({
        url: params.url,
        eventTypes: uniqueEventTypes,
        contractVersion,
        status: nextStatus,
        approvalNotifiedAt: needsReapproval
          ? null
          : existing.approvalNotifiedAt,
        // enableSubscription trusts approvedAt, so it must not outlive what was approved.
        approvedAt: needsReapproval ? null : existing.approvedAt,
        approvedBy: needsReapproval ? null : existing.approvedBy,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(eventSubscriptions.tenantId, params.tenantId),
          eq(eventSubscriptions.id, existing.id),
        ),
      )
      .returning();
    if (!updated) {
      throw new EventSubscriptionError(
        "SUBSCRIPTION_NOT_FOUND",
        "Event subscription not found",
      );
    }

    if (needsReapproval) {
      await notifyTenantAdminsPendingApproval(
        tx,
        params.tenantId,
        updated.id,
        params.url,
      );
    } else if (prevCategories.size > 0 && nextCategories.length === 0) {
      try {
        await retireRegisterEntry(tx, {
          tenantId: params.tenantId,
          flowKind: "event_subscription",
          flowId: updated.id,
          actorId,
          actorKind: "service",
          reason: "no_personal_data",
        });
      } catch (err) {
        if (
          !(
            err instanceof Error &&
            err.name === "DataRegisterError" &&
            (err as { code?: string }).code === "ENTRY_NOT_FOUND"
          )
        ) {
          throw err;
        }
      }
    }

    await writeAuditEntry(tx, {
      tenantId: params.tenantId,
      actorId,
      actorType: "service",
      resourceType: "event_subscription",
      resourceId: updated.id,
      action: "event_subscription.updated",
      metadata: {
        url: sanitizeUrlForAudit(params.url),
        eventTypes: uniqueEventTypes,
        status: nextStatus,
      },
    });

    return {
      created: false,
      subscription: await toSubscriptionView(tx, params.tenantId, updated),
    };
  });
}
