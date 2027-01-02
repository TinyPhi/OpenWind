import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  jsonb,
  timestamp,
  index,
  foreignKey,
  unique,
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { tenants, registeredServices } from "./platform.js";

export const EVENT_SUBSCRIPTION_STATUSES = [
  "pending_approval",
  "active",
  "paused",
  "disabled",
] as const;
export type EventSubscriptionStatus =
  (typeof EVENT_SUBSCRIPTION_STATUSES)[number];

export const EVENT_SUBSCRIPTION_DELIVERY_STATUSES = [
  "held",
  "queued",
  "delivered",
  "exhausted",
  "dropped",
] as const;
export type EventSubscriptionDeliveryStatus =
  (typeof EVENT_SUBSCRIPTION_DELIVERY_STATUSES)[number];

export const EVENT_SUBSCRIPTION_ATTEMPT_STATUSES = [
  "pending",
  "success",
  "failed",
  "exhausted",
] as const;
export type EventSubscriptionAttemptStatus =
  (typeof EVENT_SUBSCRIPTION_ATTEMPT_STATUSES)[number];

export const EVENT_SUBSCRIPTION_ERROR_CATEGORIES = [
  "timeout",
  "http_status",
  "network",
  "egress_blocked",
  "tls",
] as const;
export type EventSubscriptionErrorCategory =
  (typeof EVENT_SUBSCRIPTION_ERROR_CATEGORIES)[number];

/**
 * eventSubscriptions — tenant-scoped webhook event subscriptions
 * (ADR-010 Decision 3, #1237, docs/specs/event-subscriptions.md).
 *
 * RLS is enabled AND forced (migration 0200). Every query must also filter
 * explicitly by `tenant_id`. Signing secrets are stored exclusively as
 * OpenBao Transit ciphertext (`@platform/secrets`).
 */
export const eventSubscriptions = pgTable(
  "event_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    registeredServiceId: uuid("registered_service_id"),
    url: text("url").notNull(),
    eventTypes: text("event_types").array().notNull(),
    workflowIds: uuid("workflow_ids").array(),
    contractVersion: integer("contract_version").default(1).notNull(),
    secretCiphertext: text("secret_ciphertext").notNull(),
    previousSecretCiphertext: text("previous_secret_ciphertext"),
    previousSecretExpiresAt: timestamp("previous_secret_expires_at", {
      withTimezone: true,
    }),
    status: text("status", { enum: EVENT_SUBSCRIPTION_STATUSES }).notNull(),
    statusReason: text("status_reason"),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
    statusChangedBy: text("status_changed_by"),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    pausedNotifiedAt: timestamp("paused_notified_at", { withTimezone: true }),
    approvalNotifiedAt: timestamp("approval_notified_at", {
      withTimezone: true,
    }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantIdIdUnique: unique("event_subscriptions_tenant_id_id_unique").on(
      t.tenantId,
      t.id,
    ),
    onePerServiceUnique: uniqueIndex(
      "event_subscriptions_tenant_service_unique",
    )
      .on(t.tenantId, t.registeredServiceId)
      .where(sql`${t.registeredServiceId} IS NOT NULL`),
    serviceFk: foreignKey({
      name: "event_subscriptions_service_fk",
      columns: [t.tenantId, t.registeredServiceId],
      foreignColumns: [registeredServices.tenantId, registeredServices.id],
    }).onDelete("cascade"),
    tenantIdx: index("event_subscriptions_tenant_idx").on(t.tenantId),
    tenantStatusIdx: index("event_subscriptions_tenant_status_idx").on(
      t.tenantId,
      t.status,
    ),
  }),
);

/**
 * eventSubscriptionDeliveries — delivery store & 7-day held-event buffer
 * (docs/specs/event-subscriptions.md §I, R4, R7, R9).
 *
 * No copy of `data` is stored in BullMQ job data or dead_letter_events:
 * workers read `data` from this row at each attempt, and null it on delivery
 * or 7 days after `occurred_at`.
 */
export const eventSubscriptionDeliveries = pgTable(
  "event_subscription_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id").notNull(),
    outboxEventId: uuid("outbox_event_id"),
    deliveryId: uuid("delivery_id").notNull().unique(),
    eventType: text("event_type").notNull(),
    workItemId: uuid("work_item_id"),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    data: jsonb("data"),
    subjectUserIds: text("subject_user_ids")
      .array()
      .default(sql`'{}'::text[]`)
      .notNull(),
    status: text("status", {
      enum: EVENT_SUBSCRIPTION_DELIVERY_STATUSES,
    }).notNull(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantIdIdUnique: unique(
      "event_subscription_deliveries_tenant_id_id_unique",
    ).on(t.tenantId, t.id),
    subscriptionFk: foreignKey({
      name: "event_subscription_deliveries_subscription_fk",
      columns: [t.tenantId, t.subscriptionId],
      foreignColumns: [eventSubscriptions.tenantId, eventSubscriptions.id],
    }).onDelete("cascade"),
    outboxDedupUnique: uniqueIndex(
      "event_subscription_deliveries_sub_outbox_unique",
    )
      .on(t.subscriptionId, t.outboxEventId)
      .where(sql`${t.outboxEventId} IS NOT NULL`),
    tenantSubCreatedIdx: index(
      "event_subscription_deliveries_tenant_sub_created_idx",
    ).on(t.tenantId, t.subscriptionId, t.createdAt),
    tenantStatusOccurredIdx: index(
      "event_subscription_deliveries_tenant_status_occurred_idx",
    ).on(t.tenantId, t.status, t.occurredAt),
    heldReplayIdx: index("event_subscription_deliveries_held_replay_idx")
      .on(t.tenantId, t.subscriptionId, t.workItemId, t.sequence)
      .where(sql`${t.status} = 'held'`),
  }),
);

/**
 * eventSubscriptionAttempts — per-attempt delivery log (30-day retention).
 */
export const eventSubscriptionAttempts = pgTable(
  "event_subscription_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    deliveryRowId: uuid("delivery_row_id").notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    status: text("status", {
      enum: EVENT_SUBSCRIPTION_ATTEMPT_STATUSES,
    }).notNull(),
    httpStatus: integer("http_status"),
    latencyMs: integer("latency_ms"),
    errorCategory: text("error_category", {
      enum: EVENT_SUBSCRIPTION_ERROR_CATEGORIES,
    }),
    error: text("error"),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    deliveryFk: foreignKey({
      name: "event_subscription_attempts_delivery_fk",
      columns: [t.tenantId, t.deliveryRowId],
      foreignColumns: [
        eventSubscriptionDeliveries.tenantId,
        eventSubscriptionDeliveries.id,
      ],
    }).onDelete("cascade"),
    tenantDeliveryAttemptIdx: index(
      "event_subscription_attempts_tenant_delivery_idx",
    ).on(t.tenantId, t.deliveryRowId, t.attemptNumber),
    tenantCreatedIdx: index(
      "event_subscription_attempts_tenant_created_idx",
    ).on(t.tenantId, t.createdAt),
  }),
);

/**
 * workItemEventSequences — monotonic per-work-item sequence counter (R5). Written by the
 * outbox_events_assign_sequence trigger (migration 0203). No foreign key to tenants, like the
 * outbox_events and entity_instances rows it follows; tenant-purge.ts deletes it explicitly.
 */
export const workItemEventSequences = pgTable(
  "work_item_event_sequences",
  {
    tenantId: uuid("tenant_id").notNull(),
    workItemId: uuid("work_item_id").notNull(),
    lastSequence: bigint("last_sequence", { mode: "number" })
      .default(0)
      .notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tenantId, t.workItemId] }),
  }),
);
