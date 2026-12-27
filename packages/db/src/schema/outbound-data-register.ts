import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  index,
  unique,
  uniqueIndex,
  foreignKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  connectorCredentials,
  registeredServices,
  tenants,
} from "./platform.js";

/**
 * outbound_data_register_entries — per-tenant register of outbound personal-data flows
 * (docs/specs/outbound-personal-data-register.md, integration contract T21, #1599).
 *
 * RLS is enabled and forced. app_user has SELECT, INSERT, and column-scoped UPDATE only on
 * (status, retired_by, retired_by_kind, retired_at, retire_reason, created_by) — NO DELETE.
 * Tenant purge deletes rows via tenant_purge_role (withTenantPurgeContext).
 * event_subscription_id is added later by the event-subscriptions build (#1237).
 */
export const outboundDataRegisterEntries = pgTable(
  "outbound_data_register_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    flowKind: text("flow_kind", {
      enum: ["event_subscription", "connector"],
    }).notNull(),
    flowId: uuid("flow_id").notNull(),
    connectorInstallationId: uuid("connector_installation_id"),
    registeredServiceId: uuid("registered_service_id"),
    recipientName: text("recipient_name").notNull(),
    recipientHosts: text("recipient_hosts").array().notNull(),
    categories: text("categories").array().notNull(),
    dataSubjects: text("data_subjects").array().notNull(),
    purpose: text("purpose").notNull(),
    receiverKeepsCopy: boolean("receiver_keeps_copy").default(true).notNull(),
    legalBasis: text("legal_basis", {
      enum: [
        "consent",
        "contract",
        "legal_obligation",
        "vital_interests",
        "public_task",
        "legitimate_interests",
      ],
    }),
    legalBasisNote: text("legal_basis_note"),
    transferCountry: text("transfer_country"),
    transferSafeguard: text("transfer_safeguard"),
    adminNote: text("admin_note"),
    status: text("status", { enum: ["active", "retired"] })
      .default("active")
      .notNull(),
    supersedesId: uuid("supersedes_id").references(
      (): AnyPgColumn => outboundDataRegisterEntries.id,
    ),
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
    tenantIdx: index("outbound_data_register_entries_tenant_idx").on(
      t.tenantId,
    ),
    tenantFlowIdx: index("outbound_data_register_entries_tenant_flow_idx").on(
      t.tenantId,
      t.flowKind,
      t.flowId,
    ),
    tenantIdIdUnique: unique(
      "outbound_data_register_entries_tenant_id_id_unique",
    ).on(t.tenantId, t.id),
    oneActivePerFlow: uniqueIndex("outbound_data_register_one_active")
      .on(t.tenantId, t.flowKind, t.flowId)
      .where(sql`${t.status} = 'active'`),
    connectorFk: foreignKey({
      name: "outbound_data_register_entries_connector_fk",
      columns: [t.tenantId, t.connectorInstallationId],
      foreignColumns: [connectorCredentials.tenantId, connectorCredentials.id],
    }),
    serviceFk: foreignKey({
      name: "outbound_data_register_entries_service_fk",
      columns: [t.tenantId, t.registeredServiceId],
      foreignColumns: [registeredServices.tenantId, registeredServices.id],
    }),
    supersedesFk: foreignKey({
      name: "outbound_data_register_entries_supersedes_fk",
      columns: [t.tenantId, t.supersedesId],
      foreignColumns: [t.tenantId, t.id],
    }),
  }),
);

/**
 * outbound_data_register_notices — one row per (tenant, flow, category) an admin has been
 * notified about when a release adds a category to an existing flow (spec R3).
 */
export const outboundDataRegisterNotices = pgTable(
  "outbound_data_register_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    flowKind: text("flow_kind", {
      enum: ["event_subscription", "connector"],
    }).notNull(),
    flowId: uuid("flow_id").notNull(),
    category: text("category").notNull(),
    notifiedAt: timestamp("notified_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantIdx: index("outbound_data_register_notices_tenant_idx").on(
      t.tenantId,
    ),
    uniqueFlowCategory: uniqueIndex("outbound_data_register_notices_unique").on(
      t.tenantId,
      t.flowKind,
      t.flowId,
      t.category,
    ),
  }),
);
