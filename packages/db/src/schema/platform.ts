import {
  pgTable,
  uuid,
  text,
  jsonb,
  bigint,
  timestamp,
  date,
  index,
  foreignKey,
  unique,
  uniqueIndex,
  boolean,
  integer,
  smallint,
  primaryKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  plan: text("plan").default("standard").notNull(),
  // Maps this tenant to a Zitadel org (see docs/specs/tenant-org-id-mapping.md).
  // Nullable — demo/dev tenants may have no real org yet.
  zitadelOrgId: text("zitadel_org_id").unique(),
  /**
   * When the Zitadel organisation was deleted (sandbox delete, or an operator for a real tenant,
   * #1265). NULL with a purged tenant and a zitadel_org_id means the cleanup is outstanding.
   */
  identityCleanupAt: timestamp("identity_cleanup_at", { withTimezone: true }),
  /**
   * The demo pack a sandbox was built from (ADR-022 Amendment 1, #1261): the pack id as installed on the host, and
   * the version last applied. NULL for every real tenant and for a sandbox made without a pack. Reset re-applies it.
   */
  demoPack: text("demo_pack"),
  demoPackVersion: text("demo_pack_version"),
  // Lifecycle: provisioning → active → suspended → deleted → purged
  // text + CHECK (see migration 0001) so new states don't require ALTER TYPE
  status: text("status").default("active").notNull(),
  config: jsonb("config").default({}).notNull(),
  /** Set when status → suspended; cleared on reactivation. */
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  /** When the GDPR purge job runs (default 30 days after deletion request). */
  deletionScheduledAt: timestamp("deletion_scheduled_at", {
    withTimezone: true,
  }),
  // Multi-Org Sandbox System (docs/specs/multi-org-sandbox.md, ADR-022). False/absent for
  // every real customer tenant. platform_admin_role (migration 0134) has column-scoped
  // SELECT on exactly these three columns plus id/name/createdAt -- never on any other
  // tenants column or any other table.
  isSandbox: boolean("is_sandbox").default(false).notNull(),
  /** Past this timestamp, login + all background jobs for this tenant stop (R6). Never set for real tenants. */
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
  /** Zitadel user id of the platform_admin who created this sandbox. NULL for real tenants. */
  createdByPlatformAdmin: text("created_by_platform_admin"),
  /** Sandbox header logo: a png/jpeg/webp data URL (CHECK in migration 0155), never SVG. NULL for real tenants. */
  logo: text("logo"),
  /** The sandbox's login link is /login?org=<login_key> (R13): 16 random hex characters, unique, set at creation, never changed. NULL for real tenants (CHECK, migration 0162). */
  loginKey: text("login_key").unique(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// docs/specs/multi-org-sandbox.md T8/T21, ADR-022 -- platform-level job tracking, not
// tenant-scoped data. See migration 0137 for why this is `resultTenantId`, not
// `tenantId`: the row exists before any tenant does, and this table never holds a
// tenant's business data in the first place. Deliberately holds no credentials -- T21's
// handover artifact (seeded usernames + the shared password) lives in Redis with a 7-day
// TTL (packages/auth/src/sandbox-handover-store.ts), not a durable column here; see
// migration 0137's comment for why.
export const sandboxProvisioningJobs = pgTable("sandbox_provisioning_jobs", {
  id: uuid("id").primaryKey(),
  resultTenantId: uuid("result_tenant_id"),
  requestedBy: text("requested_by").notNull(),
  orgName: text("org_name").notNull(),
  status: text("status").default("pending").notNull(),
  currentStep: text("current_step"),
  completedSteps: integer("completed_steps").default(0).notNull(),
  totalSteps: integer("total_steps").default(0).notNull(),
  zitadelOrgId: text("zitadel_org_id"),
  error: text("error"),
  rolledBack: boolean("rolled_back"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * platform_admin_audit_log — T16 (docs/specs/multi-org-sandbox.md), ADR-022 Decision 7.
 * Deliberately NOT tenant-scoped (no tenant_id column, no RLS) -- see migration 0141's
 * header comment. Written only by the sandbox-{provisioning,reset,delete} workers on the
 * privileged `db` connection; platform_admin_role only ever reads it.
 */
export const platformAdminAuditLog = pgTable("platform_admin_audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorSub: text("actor_sub").notNull(),
  action: text("action").notNull(),
  targetTenantId: uuid("target_tenant_id").notNull(),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const modules = pgTable("modules", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  version: text("version").notNull(),
  isSystem: boolean("is_system").default(false).notNull(),
  minPlan: text("min_plan").default("standard").notNull(),
  // Global, platform-wide toggle — controls whether this template appears in
  // every tenant's Templates page. Admin-only (the platform's top role — no
  // separate superadmin tier); not per-tenant. Defaults to true so existing
  // behavior (every seeded module visible) is unchanged.
  isVisible: boolean("is_visible").default(true).notNull(),
  // ADR-005: 'core' modules auto-install on tenant provisioning
  // (tenant-lifecycle.ts's provisionTenant); 'optional' modules require a
  // manual install via the Templates page. Enforced at the DB layer by a
  // CHECK constraint (migration 0051) — Drizzle's text() type doesn't model
  // the enum, so keep this in sync with that CHECK if values ever change.
  category: text("category").default("optional").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * registeredServices — tenant-scoped registry of machine/service callers that
 * authenticate with a service API key (api_keys.key_kind = 'service') without
 * an X-Acting-Person-Token (#1473, migration 0187).
 *
 * RLS is enabled AND forced. Disabling a service (`status = 'disabled'`)
 * immediately causes dual-identity middleware to reject its keys with 401.
 */
export const registeredServices = pgTable(
  "registered_services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sourceSlug: text("source_slug"),
    sourceSlugTransferredAt: timestamp("source_slug_transferred_at", {
      withTimezone: true,
    }),
    ignoredSourceUpdatesCount: bigint("ignored_source_updates_count", {
      mode: "number",
    })
      .default(0)
      .notNull(),
    revisionConflictCount: bigint("revision_conflict_count", { mode: "number" })
      .default(0)
      .notNull(),
    lastSourceUpdateAt: timestamp("last_source_update_at", {
      withTimezone: true,
    }),
    contactEmail: text("contact_email").notNull(),
    status: text("status", { enum: ["active", "disabled"] })
      .default("active")
      .notNull(),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantIdx: index("registered_services_tenant_idx").on(t.tenantId),
    tenantIdIdUnique: unique("registered_services_tenant_id_id_unique").on(
      t.tenantId,
      t.id,
    ),
    tenantNameActiveUnique: uniqueIndex(
      "registered_services_tenant_name_active_unique",
    )
      .on(t.tenantId, sql`lower(btrim(${t.name}))`)
      .where(sql`${t.status} = 'active'`),
    tenantSourceSlugUnique: uniqueIndex(
      "registered_services_tenant_source_slug_unique",
    )
      .on(t.tenantId, t.sourceSlug)
      .where(sql`${t.sourceSlug} IS NOT NULL`),
  }),
);

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    keyHashArgon2: text("key_hash_argon2"),
    scopes: text("scopes").array().default([]).notNull(),
    /** Discriminates scopes' string shape (ADR-008 Decision #6) — 'role' (legacy, unchanged) or 'action' (entity:<entityType>:<verb>, ADR-010 Tier-1 prerequisite). Existing and new keys default 'role'; see 0055_api_keys_scopes_format.sql. The `enum` option only narrows the TS type — the DB CHECK constraint (migration 0055) remains the actual runtime enforcement. */
    scopesFormat: text("scopes_format", { enum: ["role", "action"] })
      .default("role")
      .notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    /** Zitadel user id of whoever minted this key (ADR-008 Decision #2). Nullable — NULL for keys created before migration 0053. */
    createdBy: text("created_by"),
    /** Nullable — NULL means immortal (legacy keys; ADR-008 Decision #3). */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Soft-revoke marker (ADR-008 Decision #4) — resolve_api_key_by_hash excludes non-NULL rows. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by"),
    /** Set on the replacement key minted by POST /api-keys/:id/rotate; points at the key it replaced. */
    rotatedFrom: uuid("rotated_from").references((): AnyPgColumn => apiKeys.id),
    /** Third-party application record (ADR-012 Phase A). NULL for keys not minted through the third-party key-management flow. */
    applicationName: text("application_name"),
    applicationDescription: text("application_description"),
    /** Unblocks a deferred expiry-notification fast-follow (ADR-012 Decision #10). */
    applicationContactEmail: text("application_contact_email"),
    /** Makes Phase B's `aud` audience check correct (ADR-012 Decision #1). Unique across (revoked_at IS NULL AND oidc_client_id_active) keys — see migration 0068/0069/0072's partial index; expired-but-not-revoked reuse is an application-layer check, not a DB constraint. CHECK constraint (migration 0075): char_length ≤ 200; Drizzle's text() type doesn't model this, so keep this comment in sync with that CHECK if it ever changes. */
    oidcClientId: text("oidc_client_id"),
    /** Migration 0069/0072 — separates "still authenticating" (revoked_at) from "currently holds this Client ID for uniqueness purposes." Rotation needs both the dying predecessor and the new successor to authenticate/carry the same oidc_client_id value during the 24h grace window, but only one of them should count toward uniqueness — rotate.ts flips this false on the predecessor in the same transaction that inserts the successor (which keeps the column default, true). Every other code path leaves this untouched. */
    oidcClientIdActive: boolean("oidc_client_id_active")
      .default(true)
      .notNull(),
    /** docs/specs/third-party-key-external-org-mapping.md — set together, only when this key's acting-person tokens come from a DIFFERENT IdP than the tenant's primary (tenants.zitadel_org_id). NULL/NULL (the default) means "use the tenant's primary mapping," today's unchanged behavior. Enforced together (and only required when actually needed) at the API layer (create.ts), not here — same pattern as applicationName/oidcClientId above. */
    externalIssuer: text("external_issuer"),
    externalOrgId: text("external_org_id"),
    /** Migration 0087/0088 — admin-UI API Keys card view groups keys into one card per (tenant-scoped, normalized) applicationName; enforced as a real DB uniqueness constraint, same rationale as oidcClientId's global one. Same active-claim-holder pattern as oidcClientIdActive above and for the same reason: rotate.ts keeps a rotated key's predecessor row active (revoked_at untouched) for its 24h grace window while inserting a successor under the SAME applicationName — rotate.ts flips this false on the predecessor in the same update that flips oidcClientIdActive false. */
    applicationNameActive: boolean("application_name_active")
      .default(true)
      .notNull(),
    /** Migration 0175 — the tightest expiry-notice threshold (14 or 3 days) already sent to the creator; NULL = none yet. apps/worker/src/api-key-expiry-worker.ts claims it with a conditional UPDATE. expires_at only ever shortens (rotation overlap), so the marker only moves towards a tighter threshold; extending an expiry would have to clear it. Never returned by an API route. */
    expiryNoticeDays: smallint("expiry_notice_days"),
    /** Migration 0187 (#1473) — discriminates 'partner' (dual-identity, requires X-Acting-Person-Token) from 'service' (machine caller linked to registered_services, rejects X-Acting-Person-Token). DB CHECK enforces the exact pairing with serviceId and oidcClientId. */
    keyKind: text("key_kind", { enum: ["partner", "service"] })
      .default("partner")
      .notNull(),
    /** Migration 0187 (#1473) — references registered_services(tenant_id, id) via composite FK api_keys_tenant_service_fk for key_kind = 'service'; NULL for key_kind = 'partner'. */
    serviceId: uuid("service_id"),
  },
  (t) => ({
    tenantIdx: index("api_keys_tenant_idx").on(t.tenantId),
    tenantServiceFk: foreignKey({
      name: "api_keys_tenant_service_fk",
      columns: [t.tenantId, t.serviceId],
      foreignColumns: [registeredServices.tenantId, registeredServices.id],
    }),
    tenantServiceIdx: index("api_keys_tenant_service_idx")
      .on(t.tenantId, t.serviceId)
      .where(sql`${t.serviceId} IS NOT NULL`),
    // Migration 0068/0069/0072 — active (non-revoked, oidc_client_id_active)
    // keys only; see those migrations' comments for why expired-but-not-
    // revoked reuse can't also live in this predicate (partial-index
    // predicates must be immutable, `now()` isn't), and why the separate
    // oidc_client_id_active flag exists (rotation's grace-window handoff).
    oidcClientIdActiveUnique: uniqueIndex(
      "api_keys_oidc_client_id_active_unique",
    )
      .on(t.oidcClientId)
      .where(
        sql`${t.revokedAt} IS NULL AND ${t.oidcClientIdActive} = true AND ${t.oidcClientId} IS NOT NULL`,
      ),
    // Migration 0087/0088 — same active-claim-holder shape as the Client ID
    // index above, keyed by (tenant, normalized name) instead of a global
    // Client ID, since applicationName is a per-tenant human label, not a
    // platform-wide external identity.
    applicationNameActiveUnique: uniqueIndex(
      "api_keys_tenant_application_name_active_unique",
    )
      .on(t.tenantId, sql`lower(btrim(${t.applicationName}))`)
      .where(
        sql`${t.revokedAt} IS NULL AND ${t.applicationNameActive} = true AND ${t.applicationName} IS NOT NULL`,
      ),
  }),
);

/**
 * tenant_users — shadow table that records every user who has successfully
 * authenticated into a tenant.  Populated by a fire-and-forget upsert in the
 * requireAuth JWT path; used by the entity engine to validate user_ref fields
 * cross-tenant (a user_ref UUID must resolve to a user in the same tenant).
 *
 * RLS: enforced via app.tenant_id GUC, consistent with other tenant tables.
 * The auth middleware upsert runs inside withTenantContext so the GUC is set.
 */
export const tenantUsers = pgTable(
  "tenant_users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    /** External user ID — Zitadel JWT sub claim value */
    userId: text("user_id").notNull(),
    /** Email from JWT — updated on each login */
    email: text("email"),
    /** Display name from JWT name/given_name claim — updated on each login */
    displayName: text("display_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // No explicit index needed — the uniqueTenantUser unique constraint below
    // automatically creates a backing B-tree index on (tenant_id, user_id),
    // which serves as the primary lookup pattern.
    uniqueTenantUser: unique("tenant_users_tenant_user_unique").on(
      t.tenantId,
      t.userId,
    ),
  }),
);

/**
 * files — tenant-scoped file metadata with AV scan status tracking.
 * Actual file bytes live in S3; this table tracks the lifecycle.
 * RLS: enforced via app.tenant_id GUC.
 */
export const files = pgTable(
  "files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    moduleSlug: text("module_slug").notNull(),
    entityId: uuid("entity_id"),
    originalName: text("original_name").notNull(),
    /** S3 path: {tenantId}/{moduleSlug}/{entityId}/{uuid}-{filename} */
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    /** pending | clean | quarantined | scan_failed | deleted | unscanned (stored while SKIP_AV_SCAN was true) */
    scanStatus: text("scan_status").default("pending").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantScanIdx: index("files_tenant_scan_idx").on(t.tenantId, t.scanStatus),
    tenantEntityIdx: index("files_tenant_entity_idx").on(
      t.tenantId,
      t.entityId,
    ),
    entityCleanScanIdx: index("files_entity_clean_scan_idx")
      .on(t.tenantId, t.entityId, t.scanStatus)
      .where(sql`scan_status = 'clean'`),
  }),
);

/**
 * attachments — ADR-012 Phase D, third-party API file attachment lifecycle
 * (presign -> upload -> ticket binding), ahead of the actual bytes landing
 * in `files` (filesId nullable until upload completes).
 * RLS: enforced via app.tenant_id GUC.
 */
export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    ticketId: uuid("ticket_id"),
    boundAt: timestamp("bound_at", { withTimezone: true }),
    uploadedBy: text("uploaded_by").notNull(),
    actingPersonId: text("acting_person_id").notNull(),
    declaredFilename: text("declared_filename").notNull(),
    declaredSizeBytes: bigint("declared_size_bytes", {
      mode: "number",
    }).notNull(),
    declaredMimeType: text("declared_mime_type").notNull(),
    uploadTokenHash: text("upload_token_hash").notNull(),
    uploadExpiresAt: timestamp("upload_expires_at", {
      withTimezone: true,
    }).notNull(),
    filesId: uuid("files_id"),
    /** pending | uploaded | expired */
    status: text("status").default("pending").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // Partial predicates below must match migration 0077_attachments.sql's
    // actual CREATE INDEX statements exactly -- Drizzle doesn't introspect
    // partial indexes from SQL migrations, so a mismatch here would make the
    // next `drizzle-kit generate` emit a spurious drop/recreate migration.
    tenantTicketIdx: index("attachments_tenant_ticket_idx")
      .on(t.tenantId, t.ticketId)
      .where(sql`${t.ticketId} IS NOT NULL`),
    tenantStatusIdx: index("attachments_tenant_status_idx").on(
      t.tenantId,
      t.status,
    ),
    expiryIdx: index("attachments_expiry_idx")
      .on(t.uploadExpiresAt)
      .where(sql`${t.status} IN ('pending', 'uploading')`),
  }),
);

/**
 * idempotencyKeys — ADR-012 Phase G, spec R3/R4/R5/R10. Caches a third-party
 * request's result for 24h, scoped to the (tenantId, apiKeyId,
 * actingPersonId, idempotencyKey) 4-way key. Never updated after insert —
 * a same-key-different-content retry is rejected at the application layer
 * (R4) rather than overwriting this row. RLS: enforced via app.tenant_id GUC.
 */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    apiKeyId: uuid("api_key_id").notNull(),
    actingPersonId: text("acting_person_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    contentHash: text("content_hash").notNull(),
    responseStatus: integer("response_status").notNull(),
    responseBody: jsonb("response_body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => ({
    scopeUnique: unique("idempotency_keys_scope_unique").on(
      t.tenantId,
      t.apiKeyId,
      t.actingPersonId,
      t.idempotencyKey,
    ),
    expiresIdx: index("idempotency_keys_expires_idx").on(t.expiresAt),
  }),
);

/**
 * adminAuditLog — append-only audit log for all entity mutations.
 * GRANT: INSERT + SELECT only for app_user; no UPDATE or DELETE.
 * RLS: USING only policy (app_user cannot read rows outside their tenant).
 */
export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    actorId: text("actor_id").notNull(),
    /** user | api_key | service | system (service: migration 0189, #1473) */
    actorType: text("actor_type").notNull(),
    /** ADR-012 Phase B, spec R9/GAP-05 — the real person acting through a third-party API key, distinct from actorId (the key itself). NULL for every non-third-party actor. */
    actingPersonId: text("acting_person_id"),
    resourceType: text("resource_type").notNull(),
    resourceId: uuid("resource_id").notNull(),
    /** created | updated | deleted | transitioned | restored */
    action: text("action").notNull(),
    /** null for create actions; PII-redacted */
    beforeSnapshot: jsonb("before_snapshot"),
    /** null for delete actions; PII-redacted */
    afterSnapshot: jsonb("after_snapshot"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantResourceIdx: index("audit_log_tenant_resource_idx").on(
      t.tenantId,
      t.resourceType,
      t.resourceId,
    ),
    tenantActorIdx: index("audit_log_tenant_actor_idx").on(
      t.tenantId,
      t.actorId,
    ),
    // Migration 0190 (#1473): the Access Log key filter's metadata.apiKeyId arm, for service-key rows.
    tenantApiKeyIdx: index("admin_audit_log_tenant_api_key_idx").on(
      t.tenantId,
      sql`(${t.metadata} ->> 'apiKeyId')`,
    ),
    tenantCreatedIdx: index("audit_log_tenant_created_idx").on(
      t.tenantId,
      t.createdAt,
    ),
    createdAtIdx: index("admin_audit_log_created_at_idx").on(t.createdAt),
    // Migration 0167 (#1190 G3): serves the reporting audit retention batch query. The predicate
    // must stay textually equal to the sweep's `action LIKE 'reporting.%'` for the planner to use it.
    reportingCreatedIdx: index("admin_audit_log_reporting_created_idx")
      .on(t.createdAt)
      .where(sql`${t.action} LIKE 'reporting.%'`),
  }),
);

/**
 * adminAuditLogDailyRollup — ADR-012 Phase G, spec R8. Aggregate counts
 * (per tenant/day/resourceType/action) that survive the 90-day
 * admin_audit_log detail-row sweep (apps/worker/src/access-log-retention.ts).
 * "outcome" is deliberately not stored -- derived from `action` at query
 * time via @platform/audit's classifyOutcome. RLS: enforced via
 * app.tenant_id GUC (migration 0083) -- the worker's own writes use the
 * privileged connection and bypass it, same as adminAuditLog's writes.
 */
export const adminAuditLogDailyRollup = pgTable(
  "admin_audit_log_daily_rollup",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    resourceType: text("resource_type").notNull(),
    action: text("action").notNull(),
    count: bigint("count", { mode: "number" }).default(0).notNull(),
  },
  (t) => ({
    scopeUnique: unique("admin_audit_log_daily_rollup_scope_unique").on(
      t.tenantId,
      t.day,
      t.resourceType,
      t.action,
    ),
    tenantDayIdx: index("admin_audit_log_daily_rollup_tenant_day_idx").on(
      t.tenantId,
      t.day,
    ),
  }),
);

/**
 * platformSettings — single-row global platform config (see
 * 0044_platform_settings.sql). No tenant_id/RLS, deliberately: this is a
 * platform-operator concern (like modules.isVisible), not per-tenant.
 * Always read/write id=1; the DB-level CHECK enforces there's only one row.
 */
export const platformSettings = pgTable("platform_settings", {
  id: integer("id").primaryKey().default(1),
  /**
   * Kill switch for the notification outbound handoff (email/SMS/WhatsApp
   * via the external delivery service, currently unreliable/not live). When
   * false, notify.ts and notification-worker.ts skip enqueueing new
   * notify-outbound jobs; in-app delivery is unaffected either way.
   */
  outboundNotificationsEnabled: boolean("outbound_notifications_enabled")
    .default(true)
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedBy: text("updated_by"),
});

/**
 * tenantSettings — per-tenant organization configuration (#1158).
 * Tenant-scoped with RLS (see migration 0166_tenant_settings.sql).
 * One row per tenant (tenantId is primary key and foreign key to tenants.id).
 */
export const tenantSettings = pgTable("tenant_settings", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  /**
   * Default IANA timezone for the tenant (e.g. "Asia/Kolkata", "Europe/Berlin", "UTC").
   * Nullable: when NULL, features that read this setting (like the Schedule Rules
   * create modal) fall back to neutral "UTC".
   */
  defaultTimezone: text("default_timezone"),
  /**
   * Whether this tenant may define a line-items field (ADR-026, ADR-030 Decision 7). Off by default.
   * Only platform staff change it, through PATCH /admin/tenants/:id/capabilities; a tenant admin
   * can read it but not write it. A tenant with no row reads as off.
   */
  lineItemsEnabled: boolean("line_items_enabled").default(false).notNull(),
  /**
   * Whether a person holding only the `user` role sees other members' details (#1687). On by default.
   * A tenant with no row reads as on. An admin changes it through PATCH /admin/tenant-settings.
   */
  memberDetailsVisible: boolean("member_details_visible")
    .default(true)
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * The module version every installer records until the upgrade loader (docs/specs/
 * module-upgrade-workflow.md T3) derives it from a module's upgrade files. No module has an
 * upgrade file yet, so this is every module's available version.
 */
export const INITIAL_MODULE_VERSION = "0.0.1";

/**
 * tenantModuleVersions — the last module version fully applied to a tenant (#1253, ADR-004 CF-03).
 * Tenant-scoped with RLS (see migration 0182_tenant_module_versions.sql). One row per
 * (tenant, module). Not evidence that the module is installed: tenants.config.installed_modules is.
 */
export const tenantModuleVersions = pgTable(
  "tenant_module_versions",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    moduleSlug: text("module_slug").notNull(),
    appliedVersion: text("applied_version")
      .notNull()
      .default(INITIAL_MODULE_VERSION),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tenantId, t.moduleSlug] }),
    sweepIdx: index("tenant_module_versions_sweep_idx").on(
      t.moduleSlug,
      t.nextAttemptAt,
    ),
  }),
);

/**
 * tenantPackVersions — tracks the last solution pack version applied to a tenant (#1474,
 * ADR-022 Amendment 2). Tenant-scoped with RLS (migration 0186_tenant_pack_versions.sql).
 * `rowHashes` stores SHA-256 content hashes of pack-owned configuration rows so upgrades
 * deterministically detect tenant edits (even within the same second).
 * NO grants to platform_admin_role.
 */
export const tenantPackVersions = pgTable(
  "tenant_pack_versions",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    packId: text("pack_id").notNull(),
    appliedVersion: integer("applied_version").notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    appliedBy: text("applied_by"),
    rowHashes: jsonb("row_hashes")
      .$type<Record<string, string>>()
      .default({})
      .notNull(),
    lastError: text("last_error"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tenantId, t.packId] }),
  }),
);

/**
 * tenantMessagingCredentials — each organisation's messaging-provider credentials for
 * WhatsApp ticket alerts (ADR-025 Decision 6, migration 0183). One row per tenant and
 * provider; no row means WhatsApp is unavailable for that organisation.
 *
 * RLS is enabled and forced. app_user has no SELECT on api_key_ciphertext, so never
 * `select()` this table without a column list: only packages/notifications'
 * whatsapp-credentials.ts reads the ciphertext, through withMessagingCredentialReadContext.
 */
export const tenantMessagingCredentials = pgTable(
  "tenant_messaging_credentials",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** "nms" is the only provider for v1 (CHECK). */
    provider: text("provider").notNull(),
    /** Transit ciphertext of the provider key, tenant_id as derived context. Never plaintext. */
    apiKeyCiphertext: text("api_key_ciphertext").notNull(),
    /** E.164 sender the organisation chose (display only; the provider decides). */
    senderNumber: text("sender_number").notNull(),
    /** alert key -> template mapping, validated before it is written. */
    templates: jsonb("templates").default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    /** Zitadel user id of the admin who last saved it; nulled on user erasure. */
    updatedBy: text("updated_by"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tenantId, t.provider] }),
  }),
);

/**
 * connectorDefinitions — platform-wide connector catalog (ADR-009 Decision #8,
 * ADR-001's "Non-tenant-scoped tables" section names this table explicitly).
 * No tenant_id/RLS — readable by app_user, writable only by migration_user/
 * admin-role endpoints, same restriction as `modules`.
 *
 * Declarative catalog metadata only (see 0056_connector_definitions.sql) —
 * `triggers`/`actions` (packages/connector-sdk's TriggerDefinition[]/
 * ActionDefinition[]) carry functions, not serializable data, and are never
 * columns here. `allowedHosts` is a display/audit snapshot only; the actual
 * egress enforcement is packages/connector-sdk/src/runtime.ts's callApi().
 */
export const connectorDefinitions = pgTable("connector_definitions", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  version: text("version").notNull(),
  description: text("description"),
  iconUrl: text("icon_url"),
  docsUrl: text("docs_url"),
  /** communication | finance | crm | hr | storage | ecommerce | other — enforced by a DB CHECK (migration 0056), matching modules.category's pattern. */
  category: text("category").notNull(),
  allowedHosts: text("allowed_hosts").array().notNull(),
  isVisible: boolean("is_visible").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * connectorCredentials — tenant-scoped connector installation row (ADR-009
 * Decision #8, issue #363). Predates the ADR — scaffolded as a placeholder
 * in the very first migration (0000_initial_schema.sql) with a shape that
 * never matched any real consumer; reshaped in place by migration 0056 to
 * back packages/connector-sdk's ConnectorContext/ConnectorAuthConfig
 * (packages/connector-sdk/src/types.ts) rather than creating a second,
 * differently-named table.
 *
 * `secrets` is a JSONB map of credentialKey -> vault/encryption provider ciphertext, matching
 * runtime.ts's `encryptedCredentials: Record<string, string>` parameter
 * exactly — actual plaintext credentials are never stored here.
 * `cursor_state` is 1:1 polling-cursor state for polling connectors
 * (ADR-009 Decision #7), nullable.
 * `disabled_at`/`disabled_by` (migration 0063, issue #367) are the kill
 * switch — non-destructive, NULL means enabled. Every column above is
 * untouched by a disable/enable toggle.
 *
 * RLS (tenant_read/tenant_write, migration 0001) and the app_user grant
 * (SELECT/INSERT/UPDATE/DELETE, migration 0019) are unchanged by migration
 * 0056 — apps/worker/src/tenant-purge.ts's tenant-scoped delete depends on
 * the existing DELETE grant and needed no code change.
 */
export const connectorCredentials = pgTable(
  "connector_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectorDefinitions.id),
    /** credentialKey -> vault/encryption provider ciphertext (see ConnectorAuthConfig). Never plaintext. */
    secrets: jsonb("secrets").default({}).notNull(),
    /** Polling-connector cursor (e.g. last-seen IMAP UID) — 1:1 with this installation row. */
    cursorState: jsonb("cursor_state"),
    /** Kill switch (issue #367) — soft, non-destructive disable, NULL means enabled. Mirrors api_keys.revoked_at's shape. Checked by the inbound webhook gateway, outbound delivery worker, and polling scheduler/worker before processing. */
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    /** Actor (Zitadel user id) who last flipped disabledAt, if any. */
    disabledBy: text("disabled_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantIdx: index("connector_credentials_tenant_idx").on(
      t.tenantId,
      t.connectorId,
    ),
    tenantIdIdUnique: unique("connector_credentials_tenant_id_id_unique").on(
      t.tenantId,
      t.id,
    ),
    tenantConnectorUnique: unique(
      "connector_credentials_tenant_connector_unique",
    ).on(t.tenantId, t.connectorId),
  }),
);

/**
 * connectorDeliveryAttempts — one row per connector outbound delivery attempt
 * (ADR-009 Decision #9, issue #365). Tenant-scoped, RLS-protected (migration
 * 0057). Without this, a dead-lettered connector delivery simply disappears
 * (`dead_letter_events` has zero readers in apps/api or apps/admin-ui today) —
 * this table is the per-attempt log leading up to that terminal case, not a
 * replacement for it. A redrive UI/API over these rows is deliberately out of
 * scope for issue #365.
 *
 * `connectorId` is nullable + ON DELETE SET NULL (matches
 * dead_letter_events.original_event_id's pattern) — the attempt record must
 * outlive the catalog row if the connector is later removed.
 *
 * `deliveryId` is the idempotency identifier sent as the outbound request's
 * X-OpenWind-Delivery-Id header (mirrors svix-id) — stable across every retry
 * of the same logical delivery, so multiple rows here can share one value
 * (one row per attemptNumber).
 */
export const connectorDeliveryAttempts = pgTable(
  "connector_delivery_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    connectorId: uuid("connector_id").references(() => connectorDefinitions.id),
    deliveryId: uuid("delivery_id").notNull(),
    /** pending | success | failed | exhausted — enforced by a DB CHECK (migration 0057). */
    status: text("status", {
      enum: ["pending", "success", "failed", "exhausted"],
    }).notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    latencyMs: integer("latency_ms"),
    error: text("error"),
    /** Set on a 'failed' row that still has BullMQ attempts remaining; NULL on 'success'/'exhausted'. */
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantCreatedIdx: index(
      "connector_delivery_attempts_tenant_created_idx",
    ).on(t.tenantId, t.createdAt),
    deliveryIdIdx: index("connector_delivery_attempts_delivery_id_idx").on(
      t.deliveryId,
    ),
  }),
);

/**
 * pluginDefinitions — platform-wide plugin catalog (3B, docs/specs/plugin-system.md
 * R1). No tenant_id/RLS — same class as connectorDefinitions/modules. `trustTier` is
 * a single-value enum today by design (migration 0059) — widening it later is a
 * deliberate CHECK-constraint change, not a schema redesign, mirroring
 * api_keys.scopes_format's explicit-column precedent (ADR-008 Decision #6).
 * `slug` doubles as a Postgres identifier fragment (see create_plugin_schema in
 * migration 0059) — its format is enforced by a DB CHECK, not just here.
 */
export const pluginDefinitions = pgTable("plugin_definitions", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  version: text("version").notNull(),
  description: text("description"),
  iconUrl: text("icon_url"),
  docsUrl: text("docs_url"),
  category: text("category").notNull(),
  trustTier: text("trust_tier").default("first_party").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * installedPlugins — tenant-scoped install row (R2). `manifestSnapshot` freezes the
 * exact PluginManifest this tenant installed at install time, so a later
 * pluginDefinitions update doesn't retroactively change what's already running.
 */
export const installedPlugins = pgTable(
  "installed_plugins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    pluginId: uuid("plugin_id")
      .notNull()
      .references(() => pluginDefinitions.id),
    manifestSnapshot: jsonb("manifest_snapshot").notNull(),
    version: text("version").notNull(),
    /** installing | active | error | disabled — enforced by a DB CHECK (migration 0059). */
    status: text("status", {
      enum: ["installing", "active", "error", "disabled"],
    })
      .default("installing")
      .notNull(),
    errorReason: text("error_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantIdx: index("installed_plugins_tenant_idx").on(t.tenantId),
    tenantPluginUnique: unique("installed_plugins_tenant_plugin_unique").on(
      t.tenantId,
      t.pluginId,
    ),
  }),
);

/**
 * pluginErrors — R8. Any lifecycle failure / governor-limit breach (R5) / runtime
 * exception (R7) writes here instead of crashing the platform process. `pluginId` is
 * nullable + ON DELETE SET NULL, matching connectorDeliveryAttempts' pattern — the
 * error record must outlive the catalog row it references.
 */
export const pluginErrors = pgTable(
  "plugin_errors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    pluginId: uuid("plugin_id").references(() => pluginDefinitions.id),
    /** lifecycle_failure | governor_limit_breach | runtime_exception — DB CHECK (migration 0059). */
    kind: text("kind", {
      enum: ["lifecycle_failure", "governor_limit_breach", "runtime_exception"],
    }).notNull(),
    detail: jsonb("detail").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    tenantCreatedIdx: index("plugin_errors_tenant_created_idx").on(
      t.tenantId,
      t.createdAt,
    ),
  }),
);

/**
 * tenantUsageDaily — narrow (tenant_id, usage_date, metric) -> value daily aggregation table
 * (ADR-015 Decision #3, issue #505).
 */
export const tenantUsageDaily = pgTable(
  "tenant_usage_daily",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    usageDate: date("usage_date").notNull(),
    metric: text("metric").notNull(), // 'api_calls' | 'storage_bytes' | 'ai_tokens'
    value: bigint("value", { mode: "number" }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.tenantId, t.usageDate, t.metric] }),
    tenantIdx: index("tenant_usage_daily_tenant_idx").on(t.tenantId),
    tenantDateIdx: index("tenant_usage_daily_tenant_date_idx").on(
      t.tenantId,
      t.usageDate,
    ),
  }),
);
