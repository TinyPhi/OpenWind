import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  jsonb,
  timestamp,
  unique,
  index,
  uniqueIndex,
  bigint,
  customType,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** At most one open, not deleted, work item per (tenant, workflow, source_system, external_ref) (V3). */
export const OPEN_SOURCE_REF_INDEX = "entity_instances_open_source_ref_uidx";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const entityTypes = pgTable("entity_types", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id"),
  name: text("name").notNull(),
  plural: text("plural").notNull(),
  icon: text("icon"),
  moduleId: uuid("module_id"),
  allowCustomFields: boolean("allow_custom_fields").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const entityFields = pgTable(
  "entity_fields",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityTypeId: uuid("entity_type_id")
      .notNull()
      .references(() => entityTypes.id),
    tenantId: uuid("tenant_id"),
    name: text("name").notNull(),
    label: text("label").notNull(),
    fieldType: text("field_type").notNull(),
    config: jsonb("config").default({}).notNull(),
    isRequired: boolean("is_required").default(false).notNull(),
    isIndexed: boolean("is_indexed").default(false).notNull(),
    isSystem: boolean("is_system").default(false).notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),
    /**
     * PII classification — controls redaction when values are written to
     * workflow_events.metadata.  Default: 'internal'.
     * 'pii' and 'financial' values are replaced with "[REDACTED]" at INSERT.
     */
    sensitivity: text("sensitivity").default("internal").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    entityTypeNameUnique: unique().on(t.entityTypeId, t.name),
  }),
);

export const entityInstances = pgTable(
  "entity_instances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityTypeId: uuid("entity_type_id")
      .notNull()
      .references(() => entityTypes.id),
    tenantId: uuid("tenant_id").notNull(),
    workflowId: uuid("workflow_id"),
    currentState: text("current_state").default("initial").notNull(),
    fields: jsonb("fields").default({}).notNull(),
    createdBy: text("created_by"),
    assignedTo: text("assigned_to"),
    // docs/specs/third-party-api-origin-tagging.md — migration 0091. All three
    // are set together or not at all (DB CHECK constraint); NULL/NULL/NULL means
    // normal human, in-app creation (no origin tag). originMechanism is
    // "api" | "handoff" at the app layer; originOidcClientId is deliberately
    // NOT a FK (see the migration's own comment) — the live application name is
    // resolved by joining to whichever api_keys row is currently active for
    // that client id, never pinned to one historical key row. A service key has
    // no OIDC client, so its rows hold `service:<registered service id>` here and
    // in originPerformerUserId (#1558), named from registered_services; a join to
    // api_keys on this column skips those rows.
    originMechanism: text("origin_mechanism"),
    originOidcClientId: text("origin_oidc_client_id"),
    originPerformerUserId: text("origin_performer_user_id"),
    // docs/specs/ticket-severity-and-tags.md — migration 0108. NULL only on rows that
    // predate this feature; every creation path since writes one of the 4 enum values
    // (default "medium") at the app layer — see the migration's own comment for why
    // there is deliberately no DB-level DEFAULT.
    severity: text("severity").$type<
      "low" | "medium" | "high" | "critical" | null
    >(),
    dueDate: timestamp("due_date", { withTimezone: true }),
    // Mandatory-ticket-fields sync, 2026-09-21 (migration 0109). Plain
    // system column, not an entity_fields row -- same rationale as
    // due_date/severity above. NULL on rows created before this feature.
    remark: text("remark"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    searchVector: tsvector("search_vector"),
    // Integration contract source block (docs/specs/integration-contract.md C1, migration 0192).
    // All NULL on a work item with no source; the required four are set together (DB CHECK).
    // sourceSystem is the creating service's source_slug, never taken from a request.
    sourceSystem: text("source_system"),
    externalRef: text("external_ref"),
    sourceUrl: text("source_url"),
    sourceVersion: text("source_version"),
    sourceRevision: bigint("source_revision", { mode: "number" }),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    // Maintained by the entity_instances_set_closed_at trigger from the state's is_terminal; never
    // written by application code (a write is recomputed by the trigger).
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => ({
    tenantTypeIdx: index("entity_instances_tenant_type_idx").on(
      t.tenantId,
      t.entityTypeId,
    ),
    tenantStateIdx: index("entity_instances_tenant_state_idx").on(
      t.tenantId,
      t.currentState,
    ),
    tenantDeletedIdx: index("entity_instances_tenant_deleted_idx").on(
      t.tenantId,
      t.deletedAt,
    ),
    cursorIdx: index("entity_instances_cursor_idx").on(
      t.tenantId,
      t.entityTypeId,
      t.createdAt,
      t.id,
    ),
    searchIdx: index("entity_instances_search_idx").using(
      "gin",
      t.searchVector,
    ),
    openSourceRefIdx: uniqueIndex(OPEN_SOURCE_REF_INDEX)
      .on(t.tenantId, t.workflowId, t.sourceSystem, t.externalRef)
      .where(
        sql`${t.closedAt} IS NULL AND ${t.deletedAt} IS NULL AND ${t.sourceSystem} IS NOT NULL`,
      ),
  }),
);

export const entityRelations = pgTable(
  "entity_relations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    fromInstanceId: uuid("from_instance_id")
      .notNull()
      .references(() => entityInstances.id),
    toInstanceId: uuid("to_instance_id")
      .notNull()
      .references(() => entityInstances.id),
    relationType: text("relation_type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => ({
    activeFromIdx: index("entity_relations_active_from_idx")
      .on(t.tenantId, t.fromInstanceId)
      .where(sql`${t.deletedAt} IS NULL`),
    activeToIdx: index("entity_relations_active_to_idx")
      .on(t.tenantId, t.toInstanceId)
      .where(sql`${t.deletedAt} IS NULL`),
  }),
);

export const ticketAlerts = pgTable(
  "ticket_alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    instanceId: uuid("instance_id")
      .notNull()
      .references(() => entityInstances.id),
    createdBy: text("created_by").notNull(),
    note: text("note").notNull(),
    fireAt: timestamp("fire_at", { withTimezone: true }).notNull(),
    scope: text("scope").$type<"me" | "all">().notNull(),
    recipientsSnapshot: jsonb("recipients_snapshot").$type<string[]>(),
    status: text("status")
      .$type<"pending" | "fired" | "cancelled">()
      .notNull()
      .default("pending"),
    firedAt: timestamp("fired_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantInstanceIdx: index("ticket_alerts_tenant_instance_idx").on(
      t.tenantId,
      t.instanceId,
    ),
    tenantCreatedByIdx: index("ticket_alerts_tenant_created_by_idx").on(
      t.tenantId,
      t.createdBy,
    ),
  }),
);

// docs/specs/ticket-severity-and-tags.md — migration 0108. Shared, ticket-bound
// freeform tags (R4/R5). Uniqueness on (tenantId, entityInstanceId, tagText) is
// enforced at the DB level (see migration) so the "already exists on this ticket"
// dedup check can't race; tagText is stored already-normalized (trim+lowercase) by
// the write path. No UPDATE grant — tags are only ever added or removed, never
// edited in place.
export const entityInstanceTags = pgTable(
  "entity_instance_tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    // PR #659 review (Vijit), B3: the SQL migration (0108) declares
    // ON DELETE CASCADE, but the Drizzle definition omitted
    // .onDelete("cascade") -- the exact class of bug migration 0108's own
    // header comment warns about (ticket_alerts/migration 0045). Without
    // this, a future `drizzle-kit generate` diffs against a FK with no
    // CASCADE and would emit a migration silently breaking GDPR purge.
    entityInstanceId: uuid("entity_instance_id")
      .notNull()
      .references(() => entityInstances.id, { onDelete: "cascade" }),
    tagText: text("tag_text").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantInstanceTextUnique: unique(
      "entity_instance_tags_tenant_instance_text_uidx",
    ).on(t.tenantId, t.entityInstanceId, t.tagText),
    tenantInstanceIdx: index("entity_instance_tags_tenant_instance_idx").on(
      t.tenantId,
      t.entityInstanceId,
    ),
    tenantTextIdx: index("entity_instance_tags_tenant_text_idx").on(
      t.tenantId,
      t.tagText,
    ),
  }),
);

export const accessRequests = pgTable(
  "access_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    instanceId: uuid("instance_id")
      .notNull()
      .references(() => entityInstances.id),
    requesterId: text("requester_id").notNull(),
    requestedLevel: text("requested_level")
      .$type<"read_only" | "read_comment" | "read_write">()
      .notNull(),
    status: text("status")
      .$type<"pending" | "approved" | "rejected">()
      .notNull()
      .default("pending"),
    resolvedBy: text("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantInstanceIdx: index("access_requests_tenant_instance_idx").on(
      t.tenantId,
      t.instanceId,
    ),
    tenantRequesterIdx: index("access_requests_tenant_requester_idx").on(
      t.tenantId,
      t.requesterId,
    ),
  }),
);
