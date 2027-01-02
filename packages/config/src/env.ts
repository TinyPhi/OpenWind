import { z } from "zod";
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { join } from "node:path";
// Reporting (3G) development-only secret defaults live in dev-defaults.ts, so
// the one list the guards and the tests share has a single, obvious home.
import {
  DEV_SUPERSET_SECRET_KEY,
  DEV_SUPERSET_GUEST_TOKEN_SECRET,
  DEV_SUPERSET_SERVICE_ACCOUNT_PASSWORD,
  DEV_SUPERSET_ADMIN_PASSWORD,
  DEV_METRICS_TOKEN,
} from "./dev-defaults.js";
import { readsEnvFile } from "./env-file.js";

// Load .env.local from the monorepo root (walk up from cwd until we find it)
function findEnvLocal(): string | undefined {
  let dir = process.cwd();
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, ".env.local");
    if (existsSync(candidate)) return candidate;
    const parent = join(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

// Never in production: there, every setting comes from the container
// environment (the OpenBao startup loader, ADR-023 Decision 2). A stray
// .env.local must not silently fill a key that is missing from OpenBao.
const envLocalPath = readsEnvFile(process.env) ? findEnvLocal() : undefined;
if (envLocalPath) {
  loadDotenv({ path: envLocalPath, override: false });
}

// Derive individual URL vars from ZITADEL_URL / APP_URL if not already set.
// This lets .env.local use just two base vars and have everything flow from them.
// Individual vars still take priority when set explicitly (??= never overwrites).
const _raw = process.env as Record<string, string | undefined>;
if (_raw["ZITADEL_URL"]) {
  const z = _raw["ZITADEL_URL"];
  _raw["ZITADEL_ISSUER"] ??= z;
  _raw["ZITADEL_INTROSPECTION_URL"] ??= `${z}/oauth/v2/introspect`;
  _raw["ZITADEL_JWKS_URL"] ??= `${z}/oauth/v2/keys`;
}
if (_raw["APP_URL"]) {
  _raw["CORS_ORIGIN"] ??= _raw["APP_URL"];
}

function isHttpsOrDockerService(url: URL): boolean {
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && !/[.:]/.test(url.hostname))
  );
}

const EnvSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    // ── Base URL vars (new — set these in .env.local instead of the derived vars below) ──
    // ZITADEL_URL: single source for all Zitadel endpoints (issuer, JWKS, introspection).
    //   Local dev default: http://localhost:10405 (or http://zitadel:8080 inside Docker)
    //   Production:        https://owzitadel.yourcompany.com
    ZITADEL_URL: z.string().url().optional(),
    // APP_URL: the URL the frontend is served from. Drives CORS_ORIGIN.
    //   Local dev default: http://localhost:3001
    //   Production:        https://openwind.yourcompany.com
    APP_URL: z.string().url().optional(),
    DATABASE_URL: z.string().url(),
    DATABASE_POOL_MIN: z.coerce.number().int().min(1).default(2),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(10),
    // Session-scoped advisory locks (acquireTenantAdvisoryLock) need one client
    // to stay on one Postgres backend, which PgBouncer transaction pooling
    // cannot promise (#752). Set this to a direct (non-PgBouncer) app_user URL
    // wherever DATABASE_URL goes through PgBouncer; unset, locks use the main client.
    DATABASE_DIRECT_URL: z.string().url().optional(),
    DATABASE_LOCK_POOL_MAX: z.coerce.number().int().min(1).default(5),
    REDIS_URL: z.string().url(),
    // The Redis db Superset keeps its result cache in (db 2 of the compose Redis). When set, a user
    // erasure or tenant purge flushes the `superset_` and `superset_data_` key prefixes there
    // (#728, docs/specs/superset-gdpr-erasure.md). Unset, nothing is flushed.
    SUPERSET_REDIS_URL: z.string().url().optional(),
    // Whether this install runs Superset at all (#1137). "off" (default): no Superset is expected, so
    // the erasure self-check records "skipped", a user erasure reports Superset as disabled, a tenant
    // purge does not wait on Superset and nothing alerts; no other Superset variable is needed.
    // "on": Superset is expected, the self-check is mandatory and erasure fails closed ("unverified"
    // until the worker has confirmed Superset's state, a failing tenant purge). Set it to "on" on
    // the API and the worker of every deployment that runs Superset. Strict, so a typo fails startup.
    SUPERSET_DEPLOYMENT: z.enum(["off", "on"]).default("off"),
    // Superset Stage 2 (standalone SSO) is on when this is set. Superset reads it itself; the API
    // and worker read it to know whether Superset holds user accounts to erase (#728, D8), only
    // when SUPERSET_DEPLOYMENT is "on". It is OAuth wiring, not the switch for erasure.
    // Empty counts as unset, since compose passes unset variables through as empty strings.
    SUPERSET_OAUTH_CLIENT_ID: z
      .string()
      .optional()
      .transform((v) => (v?.trim() ? v.trim() : undefined)),
    // Deprecated and ignored since #1137: replaced by SUPERSET_DEPLOYMENT. Kept in the schema only so
    // the API and worker can log a startup warning when it is still set (see supersetErasureEnabledIsSet).
    SUPERSET_ERASURE_ENABLED: z.string().optional(),
    // The worker's Superset erasure self-check (#1137) runs as one BullMQ repeatable job every
    // interval, however many workers there are, and keeps its answer in Redis for the TTL. The TTL
    // must be at least twice the interval, so one slow or missed run does not leave the answer stale.
    SUPERSET_SELFCHECK_INTERVAL_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(15),
    SUPERSET_SELFCHECK_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(2)
      .max(2880)
      .default(30),
    // Disposable cache instance (LRU, no persistence). REDIS_URL is the queue/state instance and
    // must be noeviction (BullMQ jobs and locks, rate limits, MFA markers). Unset, the cache shares
    // REDIS_URL, which is fine for dev and tiny installs but warns in production (#1013).
    REDIS_CACHE_URL: z.string().url().optional(),
    // Post-auth, tenant-scoped rate limit (#195) — requireAuth() (@platform/auth)
    // enforces this per verified auth.tenantId, independent of the pre-auth
    // IP-based flood guard in apps/api's rate-limit middleware. Raised from
    // the original 100 default (2026-08-11) — a single ticket detail page
    // load alone fans out to ~8-10 parallel GET requests, and this limit is
    // shared across every concurrently active user in the tenant, not
    // per-user; 100/min collapsed under completely normal 2-user concurrent
    // browsing, not abuse. See security.md for the current documented value.
    RATE_LIMIT_TENANT_PER_MIN: z.coerce.number().int().positive().default(600),
    // Largest accepted request body for every route except file uploads (those take a fixed,
    // larger cap in apps/api/src/middleware/body-limit.ts). Over the limit: 413 PAYLOAD_TOO_LARGE.
    API_BODY_LIMIT_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .default(2 * 1024 * 1024),
    // Retention sweep defaults (docs/specs/retention-classes.md). Per-tenant
    // overrides live in tenants.config. Evidence and comment defaults are
    // placeholders pending owner/counsel confirmation.
    // The allowed range for a tenant's override, and for the defaults below, is configurable
    // (#637). The defaults of the range are the values the sweep always enforced. Hard limits
    // (at least 1 day, at most 100 years) only stop an absurd setting; the refine below keeps
    // min <= max and each default inside its range.
    RETENTION_DAYS_MIN: z.coerce.number().int().min(1).max(36500).default(7),
    RETENTION_DAYS_MAX: z.coerce.number().int().min(1).max(36500).default(3650),
    RETENTION_COMMENT_DAYS_MIN: z.coerce
      .number()
      .int()
      .min(1)
      .max(36500)
      .default(30),
    RETENTION_COMMENT_DAYS_MAX: z.coerce
      .number()
      .int()
      .min(1)
      .max(36500)
      .default(3650),
    RETENTION_EVIDENCE_DAYS_MIN: z.coerce
      .number()
      .int()
      .min(1)
      .max(36500)
      .default(365),
    RETENTION_EVIDENCE_DAYS_MAX: z.coerce
      .number()
      .int()
      .min(1)
      .max(36500)
      .default(7300),
    // Shortening a retention window deletes data at the next sweep and cannot be undone, so the
    // PATCH asks for confirmShorten: true. Only the literal "false" turns the requirement off; a
    // typo keeps it on.
    RETENTION_REQUIRE_SHORTEN_CONFIRM: z
      .string()
      .transform((v) => v !== "false")
      .prefault("true"),
    RETENTION_DEFAULT_DAYS: z.coerce.number().int().min(1).default(90),
    RETENTION_COMMENT_DAYS: z.coerce.number().int().min(1).default(365),
    RETENTION_EVIDENCE_DAYS: z.coerce.number().int().min(1).default(2555),
    // ADR-019 Stage 2 criterion 14 (#1139): reporting.* audit row retention cap (default 90 days).
    // The floor matches the age bound in migration 0164's RLS policies, so the role could not
    // delete a younger row anyway. The ceiling is 90 because the access-log sweep deletes every
    // admin_audit_log row older than 90 days, so a longer window could not be honoured.
    REPORTING_AUDIT_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(30)
      .max(90)
      .default(90),
    RETENTION_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(100)
      .max(50000)
      .default(5000),
    RETENTION_BATCH_PAUSE_MS: z.coerce
      .number()
      .int()
      .min(0)
      .max(5000)
      .default(50),
    // docs/specs/user-data-export.md (#642) — GDPR Art. 15/20 data-subject export.
    // TTL is how long the generated file stays downloadable before the daily
    // retention sweep deletes it; the row limit caps each table in the bundle
    // (truncation is recorded in the bundle metadata); include-audit controls whether the
    // subject's admin_audit_log entries go in. Strict "true"/"false" so a typo fails startup.
    USER_EXPORT_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    USER_EXPORT_ROW_LIMIT: z.coerce
      .number()
      .int()
      .min(100)
      .max(100000)
      .default(10000),
    USER_EXPORT_INCLUDE_AUDIT: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    // docs/temporal-scheduler-design.md §3.1/§3.5 — the scheduler tick's poll
    // interval and its cap on missed fires executed in one catch-up run
    // (SCHEDULE_CATCH_UP_MAX exists specifically so a long worker outage on a
    // frequent rule can't flood the tenant with hundreds of retroactive tickets).
    SCHEDULE_TICK_INTERVAL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(60),
    SCHEDULE_CATCH_UP_MAX: z.coerce.number().int().min(1).max(100).default(24),
    // ADR-017 addendum 2026-11-30, Decision A2 -- the closest two scheduled fires of one rule may
    // be. Creating or re-timing a rule below it is a 422; the tick thins an existing one to it.
    // Each fire creates a ticket, which costs far more than its execution-log row. At most 23
    // hours, so a daily rule is never refused or thinned by a 23-hour daylight-saving day.
    SCHEDULE_MIN_INTERVAL_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1380)
      .default(60),
    // docs/specs/oncall-team-rotation.md R6 -- how often the recurring-roster worker polls for
    // rotations whose next window is due; a window is created at most one interval late, and
    // the 2-day notice lead leaves ample room for that lag.
    ONCALL_ROTATION_TICK_INTERVAL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(300),
    // ADR-012 Phase G, ADR-013 — two more tiers on top of the tenant one
    // above, specific to third-party API-key traffic: aggregate per-key
    // (this key's total request volume, regardless of which acting person)
    // and per-(key,person) (a single acting person's own share of that
    // key's traffic). Whichever of the three tiers is hit first applies.
    RATE_LIMIT_API_KEY_PER_MIN: z.coerce.number().int().positive().default(200),
    RATE_LIMIT_API_KEY_PERSON_PER_MIN: z.coerce
      .number()
      .int()
      .positive()
      .default(20),
    // ADR-013, #692 — per-(tenant, user) cap on entity-list exports, which can
    // each pull up to 10,000 rows including PII/financial fields.
    RATE_LIMIT_EXPORT_PER_MIN: z.coerce.number().int().positive().default(5),
    // docs/specs/multi-org-sandbox.md R13 -- per-IP cap on the unauthenticated login-page brand
    // lookup (GET /public/org-branding/:key). It has its own bucket, apart from the /auth class
    // (10/min, shared with sign-in), so a flood here can neither lock a visitor out of signing in
    // nor hide inside that bucket. A visitor makes one lookup per login-page load, so 30 is
    // generous for a shared office address and still stops key scanning.
    RATE_LIMIT_PUBLIC_BRANDING_PER_MIN: z.coerce
      .number()
      .int()
      .positive()
      .default(30),
    // docs/specs/multi-org-sandbox.md T7, security review — per-platform_admin cap on
    // POST /platform-admin/sandboxes. The generic global rate limit (500/min/IP) is sized
    // for ordinary CRUD, not for a route whose happy path drives ~21+ outbound Zitadel
    // calls (1 org + up to 20 accounts) and a real tenant insert per accepted request.
    // Deliberately low -- a single trusted operator (§C) has no legitimate reason to
    // create sandboxes faster than this.
    RATE_LIMIT_SANDBOX_PROVISIONING_PER_MIN: z.coerce
      .number()
      .int()
      .positive()
      .default(3),
    // docs/specs/multi-org-sandbox.md R11, ADR-022 — caps how many concurrently-active
    // (non-deleted) sandboxes a single platform_admin can have open at once, so a
    // compromised/scripted/fat-fingered platform_admin account can't spin up an unbounded
    // number of real Zitadel orgs + accounts. Config value, not hardcoded in route logic.
    PLATFORM_ADMIN_MAX_ACTIVE_SANDBOXES: z.coerce
      .number()
      .int()
      .positive()
      .default(10),
    // docs/specs/multi-org-sandbox.md R1, ADR-022 — local-dev-only bypass for the TOTP MFA
    // requirement on platform_admin login (setting up a real authenticator app against
    // every local Zitadel instance is impractical for day-to-day dev). Same safety bar as
    // DEV_TENANT_ID/SKIP_AV_SCAN below: the refine makes it structurally impossible to
    // enable in production, not just discouraged by convention. Only the literal "true" turns
    // it on, like SKIP_AV_SCAN: z.coerce.boolean() read "false" as true, so writing
    // PLATFORM_ADMIN_MFA_DEV_BYPASS=false silently left the bypass on.
    PLATFORM_ADMIN_MFA_DEV_BYPASS: z
      .string()
      .transform((v) => v === "true")
      .prefault("false"),
    // ADR-022 Decision 10, #865 — sandbox reset and delete are the two irreversible
    // platform_admin actions, so they need a verification this recent even though the
    // general MFA window is 12 hours. Config, not hardcoded: the bounds keep it a real
    // step-up (at least a minute, so a code can be typed and the action completed; at most
    // 15 minutes, so it cannot be stretched back into the long window it exists to narrow).
    PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(900)
      .default(300),
    // #929 — the remaining platform_admin MFA timings, with the values they were hardcoded at
    // as defaults. The bounds keep each one safe: the verified session is capped at 24h (ADR-022
    // Decision 10 sets 12h), a code lives 1-30 minutes (long enough to type, short enough to
    // limit guessing), and at most 5 guesses per code. The cap is 5, not higher, because the
    // per-admin limit across codes (MAX_FAILED_VERIFIES in platform-admin-mfa.ts, 5 per 30
    // minutes) locks an admin out at the fifth wrong code whatever the per-code cap is, so a
    // larger value would be a setting that does nothing. Refines below keep the code lifetime and
    // the fresh window within the session lifetime.
    PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(900)
      .max(86400)
      .default(43200),
    PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(1800)
      .default(600),
    PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(5)
      .default(5),
    // #801 — minimum gap between two verification-code emails for one admin, so the
    // resend path cannot be used to flood an inbox. Enforced per admin, on top of the
    // global per-IP rate limit.
    PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS: z.coerce
      .number()
      .int()
      .min(5)
      .max(300)
      .default(30),
    // ADR-012 Phase G, spec R6 — the third-party acting-person JWT path
    // (verifyJwtWithAudience) rejects a token whose iat is older than this,
    // independent of Zitadel's own exp-based expiry. A startup warning (not
    // a hard failure — a wide value isn't invalid config, just worth a
    // human's attention) fires below if this is ever set above 30 minutes.
    JWT_MAX_TOKEN_AGE_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(15 * 60),
    ZITADEL_ISSUER: z.string().url(),
    // Which release this is. Baked into the production images (#1737); a source run has neither.
    OPENWIND_VERSION: z.string().min(1).default("unversioned"),
    OPENWIND_COMMIT: z.string().min(1).default("unknown"),
    // Which identity provider adapter OpenWind runs against (ADR-032 Decision 6). Zitadel is the only
    // one today. The default is explicit, not a silent fallback: an existing deployment keeps working,
    // and any other value fails startup here instead of selecting a permissive adapter.
    IDENTITY_PROVIDER: z.enum(["zitadel"]).default("zitadel"),
    // Override the JWKS fetch URL when running inside Docker (issuer claim still
    // matches localhost:8080 in the JWT, but we fetch keys via container hostname).
    ZITADEL_JWKS_URL: z.string().url().optional(),
    // Required — used by JWKS middleware to validate the JWT aud claim.
    // .min(1): an empty string would otherwise pass z.string() and silently
    // disable audience validation at runtime (jwks.ts) instead of failing
    // closed here at boot.
    // ZITADEL_PROJECT_ID may fall back to this value in zitadel-management.ts.
    ZITADEL_AUDIENCE: z.string().min(1),
    // Dev fallback: used as tenantId when urn:zitadel:iam:user:resourceowner:id is absent (instance admin login).
    // Must never be set in production — it bypasses tenant isolation for instance-admin logins.
    DEV_TENANT_ID: z.string().optional(),
    // The Zitadel org UUID that belongs to platform operators. When set, admin
    // tenant lifecycle routes (GET/PATCH/DELETE /admin/tenants/:id) verify that
    // the caller's auth.tenantId matches this value — blocking a customer user
    // who has been granted 'superadmin' from accessing other tenants' lifecycle
    // routes. Unset in dev/test (where DEV_TENANT_ID already unifies tenantIds).
    // z.guid() on purpose: it is zod 3's uuid() check; zod 4's uuid() also wants RFC 9562
    // version and variant digits and would reject seeded ids like 00000000-0000-0000-0000-000000000001.
    // It only gates by exact match against auth.tenantId, so the shape check adds no access.
    PLATFORM_ORG_ID: z.guid().optional(),
    // Service account key JSON (raw JSON string from Zitadel console).
    // Used to call the Zitadel Management API for live role/user queries.
    // Store the full JSON string. Never commit this value.
    ZITADEL_SERVICE_ACCOUNT_KEY: z.string().optional(),
    // Base64-encoded service account key — written by bootstrap.
    // Fallback when ZITADEL_SERVICE_ACCOUNT_KEY is absent.
    ZITADEL_KEY_JSON: z.string().optional(),
    // docs/specs/multi-org-sandbox.md T4, ADR-022 — a SEPARATE service account from
    // ZITADEL_SERVICE_ACCOUNT_KEY/ZITADEL_KEY_JSON above, used only by sandbox
    // provisioning (Phase 2: create org, create accounts, assign roles). Deliberately not
    // the same credential as the read-oriented management key those two serve (listOrgUsers,
    // listUserRolesByUserId, getOrgMetadataForUser) -- a bug or compromise in provisioning
    // code should not inherit whatever scope the general management key carries, and vice
    // versa. The Zitadel-console side of this (creating this service account/machine user
    // with the narrowest role that still permits org + human-user creation, e.g. "Org
    // Manager" scoped to this project, not instance-wide "IAM Owner") is a manual setup
    // step outside this repo -- no code here can create a Zitadel service account on its
    // own behalf. Same raw-JSON-or-base64 shape as the pair above.
    ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY: z.string().optional(),
    ZITADEL_PROVISIONING_KEY_JSON: z.string().optional(),
    // Project ID — defaults to ZITADEL_AUDIENCE which is the project ID in this setup.
    ZITADEL_PROJECT_ID: z.string().optional(),
    // Token introspection — used for sensitive ops that require active-token verification
    ZITADEL_INTROSPECTION_URL: z.string().url(),
    ZITADEL_INTROSPECTION_CLIENT_ID: z.string(),
    ZITADEL_INTROSPECTION_CLIENT_SECRET: z.string(),
    // Required in production — the exact origin the admin-ui is served from.
    // In development/test the API accepts all http://localhost:* origins.
    CORS_ORIGIN: z.string().url().optional(),
    // Who delivers notification e-mail: a service of your own at NOTIFICATION_SERVICE_URL that implements
    // docs/notification-outbound-contract.md, or Novu (Cloud or self-hosted). Empty counts as unset.
    NOTIFICATION_PROVIDER: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.enum(["service", "novu"]).default("service"),
    ),
    // Only for NOTIFICATION_PROVIDER=novu; the refines below require both.
    NOVU_API_KEY: z.string().optional(),
    NOVU_API_URL: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().url().optional(),
    ),
    // The Novu workflow that holds the e-mail template.
    NOVU_WORKFLOW_ID: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().default("openwind-notification"),
    ),
    // In-app notification hub (docs/specs/in-app-notification-hub.md).
    // Single hardcoded admin recipient for system.error notifications — role
    // membership isn't queryable from our DB today (roles are JWT-only
    // claims from Zitadel), so this is a deliberate placeholder until proper
    // admin-role resolution is built. Editable at any time; optional so a
    // tenant without one configured just gets no system.error recipients.
    SYSTEM_ADMIN_USER_ID: z.string().optional(),
    // Outbound handoff seam to the externally-owned email/SMS/WhatsApp
    // service. Contract is unresolved as of this feature — when unset, the
    // outbound worker logs and marks the notification 'sent' as a no-op
    // rather than retrying forever against a service that doesn't exist yet.
    NOTIFICATION_SERVICE_URL: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().url().optional(),
    ),
    // WhatsApp ticket alerts through NMS (ADR-025). NMS holds the Meta/WABA
    // setup and the sender; each organisation saves its own NMS project key,
    // sender number and template mapping in Settings (stored Transit-encrypted
    // in tenant_messaging_credentials), so the server only needs the switch
    // and NMS's base URL. Off unless switched on; the refines below require
    // the base URL (https) when it is, and OpenBao in production.
    NOTIFY_WHATSAPP_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    // .env.example ships this line empty, and an empty string is a value to zod, not "unset".
    NOTIFY_BASE_URL: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().url().optional(),
    ),
    // At most one WhatsApp alert per ticket in this window, so a busy ticket
    // doesn't flood the phone (each message also costs money). 0 = no limit.
    NOTIFY_WHATSAPP_COOLDOWN_MINUTES: z.coerce
      .number()
      .int()
      .min(0)
      .max(1440)
      .default(15),
    // Alerts to one person are collected for this long, then sent: one by one
    // (below the threshold) or as one bundled message. 0 = send right away.
    NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(3600)
      .default(120),
    // This many alerts or more in one window go out as one bundled message
    // (needs a "ticket.bundle" template; without one they go one by one).
    NOTIFY_WHATSAPP_BUNDLE_THRESHOLD: z.coerce
      .number()
      .int()
      .min(2)
      .max(100)
      .default(5),
    // Seconds between two messages to the same phone, so WhatsApp doesn't
    // drop a burst. Guaranteed only while the bundle window is above 0, and not
    // between windows retried after an outage.
    NOTIFY_WHATSAPP_SEND_GAP_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(60)
      .default(6),
    // When the WhatsApp ticket summary goes out: a 5-field cron in the given
    // IANA timezone. Default every Monday 10:00 UTC. One time zone for every
    // schedule in v1; a per-user zone is later work (ADR-025 Decision 6).
    NOTIFY_WHATSAPP_SUMMARY_CRON: z
      .string()
      .trim()
      .regex(
        /^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/,
        'must be a 5-field cron, e.g. "0 10 * * 1"',
      )
      .default("0 10 * * 1"),
    NOTIFY_WHATSAPP_SUMMARY_TIMEZONE: z
      .string()
      .trim()
      .default("UTC")
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, "must be an IANA timezone, e.g. Asia/Kolkata"),
    // Where operational alerts go (today: the daily Zitadel machine-key expiry digest,
    // docs/deployment-hardening.md). A comma-separated list of addresses; unset or empty
    // means alerts are only logged and exposed as metrics, never emailed.
    OPS_ALERT_EMAIL: z
      .string()
      .optional()
      .refine(
        (v) =>
          v === undefined ||
          v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .every((e) => z.string().email().safeParse(e).success),
        {
          message:
            "OPS_ALERT_EMAIL must be a comma-separated list of email addresses",
        },
      ),
    // docs/specs/mandatory-ticket-fields.md: a workflow record missing title, due date,
    // remark or severity is rejected (422) under "enforce", the default since every creator
    // supplies them and the backfill migration filled older records. "log" only reports it;
    // keep it as an emergency switch.
    MANDATORY_FIELDS_MODE: z.enum(["log", "enforce"]).default("enforce"),
    // S2S auth for the outbound handoff (docs/notification-outbound-contract.md's
    // auth section) — a DEDICATED Zitadel machine user/key, deliberately
    // separate from ZITADEL_SERVICE_ACCOUNT_KEY/ZITADEL_KEY_JSON (which
    // authenticate as openwind-api-bot for Zitadel's own management API).
    // Never share this key with the outbound service — it only ever mints
    // tokens on our side; the outbound service verifies them via Zitadel's
    // public JWKS, it never needs the private key itself.
    NOTIFICATION_ZITADEL_KEY_JSON: z.string().optional(),
    // The dedicated Zitadel project ID the M2M token's `aud` claim must
    // contain (requested via scope urn:zitadel:iam:org:project:id:<id>:aud).
    // A project separate from the main app project, deliberately, so a
    // human end-user's own access token can never satisfy the outbound
    // service's audience check (see docs/notification-outbound-contract.md).
    NOTIFICATION_ZITADEL_AUDIENCE: z.string().optional(),
    // Local-disk file storage (replaces presigned S3 URLs — see
    // docs/specs/local-disk-file-storage.md). In-container path only; the
    // host-side bind-mount source is FILES_STORAGE_PATH_HOST, a
    // docker-compose-only var never read by application code.
    FILES_STORAGE_PATH: z.string().default("/data/files"),
    // docs/specs/demo-packs.md §C — where the demo-pack CLI looks for packs. A relative path is
    // resolved against the workspace root. The directory is gitignored and holds no real data.
    DEMO_PACKS_DIR: z.string().min(1).default("demo-packs"),
    // Optional until an AI feature ships (ADR-018): @platform/ai's createClient()
    // throws AiNotConfiguredError when it is unset. Empty counts as unset.
    ANTHROPIC_API_KEY: z
      .string()
      .optional()
      .transform((v) => (v && v.trim() !== "" ? v : undefined)),
    // SSRF protection — comma-separated extra CIDR ranges to block on outbound webhooks
    // (hardcoded RFC 1918 / loopback / link-local ranges are always blocked regardless)
    SSRF_BLOCK_CIDRS: z
      .string()
      .optional()
      .transform((v) =>
        v
          ? v
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
      ),
    // Event subscriptions (#1237, docs/specs/event-subscriptions.md R7, R11):
    // Platform-wide switch (off by default until launch — holds all deliveries).
    EVENT_SUBSCRIPTIONS_ENABLED: z
      .string()
      .transform((v) => v === "true")
      .prefault("false"),
    // Per-subscription send rate limit (deliveries per minute).
    EVENT_SUBSCRIPTION_SEND_RATE_LIMIT_PER_MIN: z.coerce
      .number()
      .int()
      .min(1)
      .default(600),
    // ClamAV — virus scanning for uploaded files (2A platform services)
    CLAMAV_HOST: z.string().default("localhost"),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    // Set to "true" in dev when ClamAV is not running — files skip the queue and are stored as `unscanned`,
    // which is served only while this stays true (#1340)
    SKIP_AV_SCAN: z
      .string()
      .transform((v) => v === "true")
      .prefault("false"),
    // Secrets Provider: "openbao" for external vault, "local" for local AES-256-GCM encryption,
    // "none" to run without encryption: credentials can then be neither saved nor used (#1764)
    SECRETS_PROVIDER: z.enum(["openbao", "local", "none"]).default("openbao"),
    // OpenBao — Transit envelope encryption for connector credentials
    OPENBAO_ADDR: z.string().url().optional(),
    OPENBAO_TRANSIT_KEY: z.string().default("platform-credentials"),
    // Dev: static root token. Prod: leave unset and use AppRole instead.
    // Empty or whitespace counts as unset: an empty value used to pass the
    // refine below and fail only at the first decrypt.
    OPENBAO_TOKEN: z
      .string()
      .optional()
      .transform((v) => (v && v.trim() !== "" ? v : undefined)),
    // AppRole auth (production) — both required together when OPENBAO_TOKEN is absent
    OPENBAO_ROLE_ID: z
      .string()
      .optional()
      .transform((v) => (v && v.trim() !== "" ? v : undefined)),
    OPENBAO_SECRET_ID: z
      .string()
      .optional()
      .transform((v) => (v && v.trim() !== "" ? v : undefined)),
    // Or the path of a file holding the secret ID, so it is not in the environment (ADR-023 OQ-2).
    OPENBAO_SECRET_ID_FILE: z
      .string()
      .optional()
      .transform((v) => (v && v.trim() !== "" ? v : undefined)),
    // Telemetry and Tracing (Stage 0)
    TELEMETRY_ENABLED: z
      .string()
      .transform((v) => v === "true")
      .prefault("false"),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
    OTEL_SERVICE_NAME: z.string().optional(),
    METRICS_TOKEN: z.string().default(DEV_METRICS_TOKEN),
    OTEL_TRACE_SAMPLE_RATIO: z
      .string()
      .transform((v) => parseFloat(v))
      .prefault("0.01"),
    // Error Tracking (Stage 1)
    ERROR_TRACKING_PROVIDER: z
      .enum(["sentry", "glitchtip", "bugsink", "none"])
      .default("none"),
    SENTRY_DSN: z.string().url().optional(),
    // Trusted Proxies Configuration (e.g. "true", "false", or comma-separated IPs/CIDRs)
    TRUST_PROXY: z.string().default("false"),
    // Reporting — embedded Superset dashboards (3G Stage 1).
    // Two URLs are required, not one: inside a container `localhost` is that
    // container, so the browser-facing origin and the API→Superset origin are
    // never the same value in a real deployment. Validated as different in
    // production by a refine below.
    SUPERSET_SITE_URL: z.string().url().default("http://localhost:8088"),
    SUPERSET_INTERNAL_URL: z.string().url().default("http://superset:8088"),
    // Secrets: dev defaults exist so a fresh clone runs (filled in by the
    // transform at the end, outside production only), and the refines below
    // reject every one of them in production. A usable default reaching a
    // deployment is the CVE-2023-27524 attack class (known signing key →
    // forged session), not a hygiene nit — see the reporting spec §P7.
    //
    // In production there is no default: a service gets only the Superset
    // secrets it uses (ADR-023 Decision 3 — the API needs only the service
    // account password; the worker none), and each value that IS set is
    // checked. Presence per service is enforced at deploy time by the OpenBao
    // loader's BAO_REQUIRED_KEYS.
    //
    // Never empty, in any environment: an empty value is not the dev default,
    // so without min(1) it would slip past the production guards below and hand
    // Superset an empty signing key. The 32-character floor for the two
    // signing keys is enforced in production only (refines below), so the
    // shorter dev defaults keep a fresh clone working.
    SUPERSET_SECRET_KEY: z.string().min(1).optional(),
    SUPERSET_GUEST_TOKEN_SECRET: z.string().min(1).optional(),
    SUPERSET_SERVICE_ACCOUNT_USER: z.string().default("service_account"),
    SUPERSET_SERVICE_ACCOUNT_PASSWORD: z.string().min(1).optional(),
    SUPERSET_ADMIN_PASSWORD: z.string().min(1).optional(),
    // Dashboards are addressed by slug, never by UUID. The embedded UUID the
    // iframe needs is generated by Superset when embedding is enabled, so it
    // cannot be pinned here — the API resolves it from the slug at runtime.
    // A UUID literal in source would also break a fresh clone, where
    // provisioning generates different ones (spec R17).
    SUPERSET_DASHBOARD_TENANT_SLUG: z
      .string()
      .default("openwind-tenant-overview"),
    SUPERSET_DASHBOARD_USER_SLUG: z.string().default("openwind-my-performance"),
    // The Superset *connection* name our datasets live on. Needed because a
    // dataset is looked up by table name, and a table name alone is not unique
    // across connections — a stale connection carrying a same-named dataset
    // would make the lookup order-dependent. Must match bootstrap.py's
    // SUPERSET_REPORTING_DB_NAME.
    SUPERSET_REPORTING_DB_NAME: z.string().default("OpenWind Platform"),
  })
  .refine(
    (v) => v.ERROR_TRACKING_PROVIDER === "none" || v.SENTRY_DSN !== undefined,
    {
      message:
        "SENTRY_DSN is required when ERROR_TRACKING_PROVIDER is set to a provider",
    },
  )
  .refine((v) => v.NOTIFICATION_PROVIDER !== "novu" || !!v.NOVU_API_KEY, {
    message: "NOVU_API_KEY is required when NOTIFICATION_PROVIDER is 'novu'",
  })
  .refine((v) => v.NOTIFICATION_PROVIDER !== "novu" || !!v.NOVU_API_URL, {
    message:
      "NOVU_API_URL is required when NOTIFICATION_PROVIDER is 'novu' (https://api.novu.co for Novu Cloud in the US, https://eu.api.novu.co in the EU, or your own)",
  })
  // The key and people's addresses travel to it. A host name without a dot is a service on the same Docker network;
  // the colon rules out an IPv6 address.
  .refine(
    (v) =>
      v.NODE_ENV !== "production" ||
      v.NOTIFICATION_PROVIDER !== "novu" ||
      v.NOVU_API_URL === undefined ||
      isHttpsOrDockerService(new URL(v.NOVU_API_URL)),
    {
      message:
        "NOVU_API_URL must use https in production, unless it is a service on the same Docker network",
    },
  )
  .refine(
    (v) => !v.NOTIFY_WHATSAPP_ENABLED || v.NOTIFY_BASE_URL !== undefined,
    {
      message:
        "NOTIFY_BASE_URL is required when NOTIFY_WHATSAPP_ENABLED is true",
    },
  )
  // Each organisation's NMS key is Transit-encrypted; production must not
  // rely on anything but OpenBao for it (ADR-025 Decision 6, plan item 11).
  // The persistent OpenBao of ADR-023 (#911) is still a gate for turning it on.
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.NOTIFY_WHATSAPP_ENABLED &&
        v.SECRETS_PROVIDER !== "openbao"
      ),
    {
      message:
        "NOTIFY_WHATSAPP_ENABLED=true needs SECRETS_PROVIDER=openbao in production",
    },
  )
  .refine(
    (v) => !(v.NOTIFY_WHATSAPP_ENABLED && v.SECRETS_PROVIDER === "none"),
    {
      message:
        "NOTIFY_WHATSAPP_ENABLED=true cannot be used with SECRETS_PROVIDER=none: each organisation's key must be encrypted",
    },
  )
  // The NMS key travels in a header, so never over plain http.
  .refine(
    (v) =>
      v.NOTIFY_BASE_URL === undefined ||
      v.NOTIFY_BASE_URL.startsWith("https://"),
    { message: "NOTIFY_BASE_URL must use https" },
  )
  .refine(
    (v) => v.SECRETS_PROVIDER !== "openbao" || v.OPENBAO_ADDR !== undefined,
    {
      message: "OPENBAO_ADDR is required when SECRETS_PROVIDER is 'openbao'",
    },
  )
  .refine(
    (v) =>
      v.SECRETS_PROVIDER !== "openbao" ||
      v.OPENBAO_TOKEN !== undefined ||
      (v.OPENBAO_ROLE_ID !== undefined &&
        (v.OPENBAO_SECRET_ID !== undefined ||
          v.OPENBAO_SECRET_ID_FILE !== undefined)),
    {
      message:
        "Either OPENBAO_TOKEN (dev) or OPENBAO_ROLE_ID with OPENBAO_SECRET_ID or OPENBAO_SECRET_ID_FILE (prod) must be set for 'openbao' provider",
    },
  )
  .refine(
    (v) =>
      v.OPENBAO_SECRET_ID === undefined ||
      v.OPENBAO_SECRET_ID_FILE === undefined,
    { message: "Set OPENBAO_SECRET_ID or OPENBAO_SECRET_ID_FILE, not both" },
  )
  // OpenBao in production (ADR-023 Decision 7): AppRole over https only, and
  // never the local provider, whose AES key is published in this repo.
  .refine(
    (v) => !(v.NODE_ENV === "production" && v.SECRETS_PROVIDER === "local"),
    {
      message:
        "SECRETS_PROVIDER must not be 'local' in production — the local provider's key is public, so it protects nothing",
    },
  )
  .refine(
    (v) => !(v.NODE_ENV === "production" && v.OPENBAO_TOKEN !== undefined),
    {
      message:
        "OPENBAO_TOKEN must not be set in production — use AppRole (OPENBAO_ROLE_ID and OPENBAO_SECRET_ID) instead of a static token",
    },
  )
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.OPENBAO_ADDR !== undefined &&
        !v.OPENBAO_ADDR.startsWith("https://")
      ),
    {
      message:
        "OPENBAO_ADDR must use https:// in production — tokens and secrets must not travel over plain HTTP",
    },
  )
  .refine(
    (v) =>
      !(v.NODE_ENV === "production" && v.METRICS_TOKEN === DEV_METRICS_TOKEN),
    {
      message:
        "METRICS_TOKEN must not be its development default in production — the default is published in this repo",
    },
  )
  .refine(
    (v) => !(v.NODE_ENV === "production" && v.DEV_TENANT_ID !== undefined),
    {
      message:
        "DEV_TENANT_ID must not be set in production — it bypasses tenant isolation",
    },
  )
  .refine((v) => v.NODE_ENV !== "production" || v.CORS_ORIGIN !== undefined, {
    message:
      "CORS_ORIGIN must be set in production to restrict allowed origins",
  })
  .superRefine((v, ctx) => {
    const ranges = [
      {
        name: "RETENTION_DAYS",
        min: v.RETENTION_DAYS_MIN,
        max: v.RETENTION_DAYS_MAX,
        defaultKey: "RETENTION_DEFAULT_DAYS",
        def: v.RETENTION_DEFAULT_DAYS,
      },
      {
        name: "RETENTION_COMMENT_DAYS",
        min: v.RETENTION_COMMENT_DAYS_MIN,
        max: v.RETENTION_COMMENT_DAYS_MAX,
        defaultKey: "RETENTION_COMMENT_DAYS",
        def: v.RETENTION_COMMENT_DAYS,
      },
      {
        name: "RETENTION_EVIDENCE_DAYS",
        min: v.RETENTION_EVIDENCE_DAYS_MIN,
        max: v.RETENTION_EVIDENCE_DAYS_MAX,
        defaultKey: "RETENTION_EVIDENCE_DAYS",
        def: v.RETENTION_EVIDENCE_DAYS,
      },
    ];
    for (const r of ranges) {
      if (r.min > r.max) {
        ctx.addIssue({
          code: "custom",
          message: `${r.name}_MIN must not exceed ${r.name}_MAX`,
          path: [`${r.name}_MIN`],
        });
      } else if (r.def < r.min || r.def > r.max) {
        ctx.addIssue({
          code: "custom",
          message: `${r.defaultKey} must be between ${r.name}_MIN and ${r.name}_MAX`,
          path: [r.defaultKey],
        });
      }
    }
  })
  .refine((v) => !(v.NODE_ENV === "production" && v.SKIP_AV_SCAN), {
    message:
      "SKIP_AV_SCAN must not be true in production — it stores every upload without running antivirus scanning",
  })
  .refine(
    (v) =>
      v.PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS <=
      v.PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS,
    {
      message:
        "PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS must not exceed PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS",
      path: ["PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS"],
    },
  )
  .refine(
    (v) =>
      v.PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS <=
      v.PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS,
    {
      message:
        "PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS must not exceed PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS",
      path: ["PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS"],
    },
  )
  .refine(
    (v) => !(v.NODE_ENV === "production" && v.PLATFORM_ADMIN_MFA_DEV_BYPASS),
    {
      message:
        "PLATFORM_ADMIN_MFA_DEV_BYPASS must not be true in production — it bypasses the platform_admin TOTP MFA requirement",
    },
  )
  // Reporting (3G) — a development default reaching production means the guest
  // token signing key is public knowledge, so passes can be forged offline
  // without touching the deployment. Each secret is guarded separately so the
  // error names the one that is actually wrong.
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.SUPERSET_SECRET_KEY === DEV_SUPERSET_SECRET_KEY
      ),
    {
      message:
        "SUPERSET_SECRET_KEY must not be its development default in production — a known Superset signing key forges an admin session (CVE-2023-27524 attack class)",
    },
  )
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.SUPERSET_GUEST_TOKEN_SECRET === DEV_SUPERSET_GUEST_TOKEN_SECRET
      ),
    {
      message:
        "SUPERSET_GUEST_TOKEN_SECRET must not be its development default in production — a known guest-token key lets anyone mint a pass for any tenant offline",
    },
  )
  // Signing keys shorter than 32 characters are guessable offline, which is
  // the same forgery risk as a published default.
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.SUPERSET_SECRET_KEY !== undefined &&
        v.SUPERSET_SECRET_KEY.length < 32
      ),
    {
      message:
        "SUPERSET_SECRET_KEY must be at least 32 characters in production",
    },
  )
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.SUPERSET_GUEST_TOKEN_SECRET !== undefined &&
        v.SUPERSET_GUEST_TOKEN_SECRET.length < 32
      ),
    {
      message:
        "SUPERSET_GUEST_TOKEN_SECRET must be at least 32 characters in production",
    },
  )
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.SUPERSET_SERVICE_ACCOUNT_PASSWORD ===
          DEV_SUPERSET_SERVICE_ACCOUNT_PASSWORD
      ),
    {
      message:
        "SUPERSET_SERVICE_ACCOUNT_PASSWORD must not be its development default in production",
    },
  )
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.SUPERSET_ADMIN_PASSWORD === DEV_SUPERSET_ADMIN_PASSWORD
      ),
    {
      message:
        "SUPERSET_ADMIN_PASSWORD must not be its development default in production",
    },
  )
  .refine(
    (v) =>
      v.SUPERSET_SELFCHECK_TTL_MINUTES >=
      2 * v.SUPERSET_SELFCHECK_INTERVAL_MINUTES,
    {
      message:
        "SUPERSET_SELFCHECK_TTL_MINUTES must be at least twice SUPERSET_SELFCHECK_INTERVAL_MINUTES",
    },
  )
  // R14: the two URLs address different networks — the browser cannot resolve a
  // docker service name, and inside a container `localhost` is that container.
  // Equal values in production mean one of the two is wrong, and the failure is
  // silent: the embed loads against the wrong origin instead of erroring.
  .refine(
    (v) =>
      !(
        v.NODE_ENV === "production" &&
        v.SUPERSET_SITE_URL === v.SUPERSET_INTERNAL_URL
      ),
    {
      message:
        "SUPERSET_SITE_URL and SUPERSET_INTERNAL_URL must differ in production — one is browser-facing, the other is the container-internal address",
    },
  )
  // Development defaults for the Superset secrets, never in production (see
  // the field comment above).
  .transform((v) =>
    v.NODE_ENV === "production"
      ? v
      : {
          ...v,
          SUPERSET_SECRET_KEY: v.SUPERSET_SECRET_KEY ?? DEV_SUPERSET_SECRET_KEY,
          SUPERSET_GUEST_TOKEN_SECRET:
            v.SUPERSET_GUEST_TOKEN_SECRET ?? DEV_SUPERSET_GUEST_TOKEN_SECRET,
          SUPERSET_SERVICE_ACCOUNT_PASSWORD:
            v.SUPERSET_SERVICE_ACCOUNT_PASSWORD ??
            DEV_SUPERSET_SERVICE_ACCOUNT_PASSWORD,
          SUPERSET_ADMIN_PASSWORD:
            v.SUPERSET_ADMIN_PASSWORD ?? DEV_SUPERSET_ADMIN_PASSWORD,
        },
  );

export const env = EnvSchema.parse(process.env);

export type Env = z.infer<typeof EnvSchema>;
// Exported for env.test.ts — lets a default-value test
// parse a minimal env object directly instead of mutating process.env before
// this module's top-level `env.parse(process.env)` side effect has already run.
export { EnvSchema };

/**
 * What an erasure or tenant purge does in Superset (docs/specs/superset-gdpr-erasure.md, D8).
 * "full": Stage 2 is on, so Superset holds user accounts; erase them and flush the cache.
 * "cache-only": Stage 2 is off; guests are not stored as Superset users, so only the cache is flushed.
 * "off": SUPERSET_DEPLOYMENT is "off": no Superset is expected, so nothing is done there (the
 *   worker's self-check can still override this when Superset reports Stage 2 on).
 */
export type SupersetErasureMode = "full" | "cache-only" | "off";

export function supersetErasureMode(
  v: Pick<Env, "SUPERSET_DEPLOYMENT" | "SUPERSET_OAUTH_CLIENT_ID">,
): SupersetErasureMode {
  if (v.SUPERSET_DEPLOYMENT === "off") return "off";
  return v.SUPERSET_OAUTH_CLIENT_ID ? "full" : "cache-only";
}

/**
 * Startup warnings about Superset settings that are ignored or contradict each other. The API and
 * the worker log each one once at startup (config cannot log: the logger depends on it).
 */
export function supersetConfigWarnings(
  v: Pick<
    Env,
    | "SUPERSET_DEPLOYMENT"
    | "SUPERSET_OAUTH_CLIENT_ID"
    | "SUPERSET_ERASURE_ENABLED"
  >,
): string[] {
  const warnings: string[] = [];
  if (v.SUPERSET_ERASURE_ENABLED !== undefined) {
    warnings.push(
      "SUPERSET_ERASURE_ENABLED is deprecated and ignored: set SUPERSET_DEPLOYMENT=on (Superset runs here) or leave it off (docs/runbooks/superset-erasure.md)",
    );
  }
  if (v.SUPERSET_DEPLOYMENT === "off" && v.SUPERSET_OAUTH_CLIENT_ID) {
    warnings.push(
      "SUPERSET_OAUTH_CLIENT_ID is set but SUPERSET_DEPLOYMENT is off: this service treats Superset as absent. Set SUPERSET_DEPLOYMENT=on if Superset runs (docs/runbooks/superset-erasure.md)",
    );
  }
  return warnings;
}

export interface PlanLimits {
  apiCallsPerDay: number;
  storageBytes: number;
  aiTokensPerDay: number;
}

export const PLAN_LIMITS: Record<string, PlanLimits> = {
  standard: {
    apiCallsPerDay: 10_000,
    storageBytes: 10 * 1024 * 1024 * 1024, // 10 GB
    aiTokensPerDay: 50_000,
  },
  premium: {
    apiCallsPerDay: 100_000,
    storageBytes: 100 * 1024 * 1024 * 1024, // 100 GB
    aiTokensPerDay: 500_000,
  },
  enterprise: {
    apiCallsPerDay: 1_000_000,
    storageBytes: 1000 * 1024 * 1024 * 1024, // 1 TB
    aiTokensPerDay: 5_000_000,
  },
};
