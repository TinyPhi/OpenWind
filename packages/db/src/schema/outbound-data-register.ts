import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  index,
  foreignKey,
  unique,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  tenants,
  connectorCredentials,
  registeredServices,
} from "./platform.js";
import { automationRules } from "./automation-engine.js";
import { eventSubscriptions } from "./event-subscriptions.js";

/**
 * outboundDataRegisterEntries — per-tenant register of flows that send personal data
 * to tenant-installed external endpoints (integration contract T21, #1599,
 * docs/specs/outbound-personal-data-register.md).
 *
 * RLS is enabled AND forced (migration 0195). app_user has SELECT, INSERT, and
 * column-scoped UPDATE only (retire columns + created_by for erasure redaction) —
 * no DELETE. Tenant purge deletes via tenant_purge_role in withTenantPurgeContext.
 * A trigger enforces identity redaction and retired-row immutability.
 */
export const outboundDataRegisterEntries = pgTable(
  "outbound_data_register_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    flowKind: text("flow_kind", {
      enum: ["event_subscription", "connector", "automation_rule"],
    }).notNull(),
    flowId: uuid("flow_id").notNull(),
    eventSubscriptionId: uuid("event_subscription_id"),
    connectorInstallationId: uuid("connector_installation_id"),
    registeredServiceId: uuid("registered_service_id"),
    automationRuleId: uuid("automation_rule_id"),
    recipientName: text("recipient_name").notNull(),
    recipientHosts: text("recipient_hosts").array().notNull(),
    categories: text("categories").array().notNull(),
    dataSubjects: text("data_subjects").array().notNull(),
    purpose: text("purpose").notNull(),
    receiverKeepsCopy: boolean("receiver_keeps_copy").default(true).notNull(),
    legalBasis: text("legal_basis", {
      enum: ["6(1)(a)", "6(1)(b)", "6(1)(c)", "6(1)(d)", "6(1)(e)", "6(1)(f)"],
    }),
    legalBasisNote: text("legal_basis_note"),
    transferCountry: text("transfer_country"),
    transferSafeguard: text("transfer_safeguard"),
    adminNote: text("admin_note"),
    status: text("status", { enum: ["active", "retired"] })
      .default("active")
      .notNull(),
    supersedesId: uuid("supersedes_id"),
    createdBy: text("created_by").notNull(),
    createdByKind: text("created_by_kind", {
      enum: ["user", "service"],
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    retiredBy: text("retired_by"),
    retiredByKind: text("retired_by_kind", { enum: ["user", "service"] }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    retireReason: text("retire_reason", {
      enum: ["superseded", "flow_deleted", "no_personal_data"],
    }),
  },
  (t) => ({
    tenantIdIdUnique: unique("outbound_data_register_tenant_id_id_unique").on(
      t.tenantId,
      t.id,
    ),
    oneActiveUnique: uniqueIndex("outbound_data_register_one_active")
      .on(t.tenantId, t.flowKind, t.flowId)
      .where(sql`${t.status} = 'active'`),
    tenantIdx: index("outbound_data_register_tenant_idx").on(t.tenantId),
    tenantListIdx: index("outbound_data_register_tenant_list_idx").on(
      t.tenantId,
      t.status,
      t.flowKind,
      t.createdAt,
    ),
    supersedesIdx: index("outbound_data_register_supersedes_idx")
      .on(t.tenantId, t.supersedesId)
      .where(sql`${t.supersedesId} IS NOT NULL`),
    eventSubscriptionFk: foreignKey({
      name: "outbound_data_register_subscription_fk",
      columns: [t.tenantId, t.eventSubscriptionId],
      foreignColumns: [eventSubscriptions.tenantId, eventSubscriptions.id],
    }).onDelete("set null"),
    connectorFk: foreignKey({
      name: "outbound_data_register_connector_fk",
      columns: [t.tenantId, t.connectorInstallationId],
      foreignColumns: [connectorCredentials.tenantId, connectorCredentials.id],
    }).onDelete("set null"),
    serviceFk: foreignKey({
      name: "outbound_data_register_service_fk",
      columns: [t.tenantId, t.registeredServiceId],
      foreignColumns: [registeredServices.tenantId, registeredServices.id],
    }).onDelete("set null"),
    automationRuleFk: foreignKey({
      name: "outbound_data_register_automation_rule_fk",
      columns: [t.tenantId, t.automationRuleId],
      foreignColumns: [automationRules.tenantId, automationRules.id],
    }).onDelete("set null"),
    supersedesFk: foreignKey({
      name: "outbound_data_register_supersedes_fk",
      columns: [t.tenantId, t.supersedesId],
      foreignColumns: [t.tenantId, t.id as unknown as AnyPgColumn],
    }),
  }),
);

/**
 * outboundDataRegisterNotices — one marker row per (tenant, flow, category) an admin
 * was notified about (R3, migration 0193). Holds no user id. Deleted only on admin
 * "include", entry retirement, or deletion of a flow with no entry (plus tenant purge).
 */
export const outboundDataRegisterNotices = pgTable(
  "outbound_data_register_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    flowKind: text("flow_kind", {
      enum: ["event_subscription", "connector", "automation_rule"],
    }).notNull(),
    flowId: uuid("flow_id").notNull(),
    category: text("category").notNull(),
    notifiedAt: timestamp("notified_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    uniqueFlowCategory: unique("outbound_data_register_notices_unique").on(
      t.tenantId,
      t.flowKind,
      t.flowId,
      t.category,
    ),
    tenantIdx: index("outbound_data_register_notices_tenant_idx").on(
      t.tenantId,
    ),
  }),
);
