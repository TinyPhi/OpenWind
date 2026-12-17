# Multi-Org Sandbox System

> On-demand, isolated trial orgs for prospects — platform admin spins one up, hands it over, resets
> or deletes it later. For sales/demo use.

status: draft
created: 2026-10-05
updated: 2026-10-27

---

## §G Goal

Platform admin creates a fully working, isolated sandbox tenant (org + real seeded users + org
chart + seeded module data) in a few clicks, hands login details to an external prospect for a
real trial or live demo, and later resets or deletes it. No cross-sandbox / cross-tenant leakage.
Works identically local + server.

**Blocking prerequisite — not a task in §T:** the `platform_admin` role is a new, cross-tenant
architectural pattern (first in this codebase). Per CLAUDE.md, a human-authored ADR
(docs/decisions/ADR-022-sandboxing.md) is required before Stage 1 implementation begins. Claude
does not write this ADR.

## §C Constraints

| constraint   | value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| stack        | Hono API, Drizzle+Postgres (RLS), BullMQ worker, Zitadel (shared project, new org per sandbox), Refine/shadcn admin-ui                                                                                                                                                                                                                                                                                                                                                                     |
| auth         | `platform_admin` = Zitadel role claim, same OIDC mechanism as `admin`/`agent`/`user`, but NOT tenant-scoped — dedicated `/platform-admin` login route, required MFA                                                                                                                                                                                                                                                                                                                        |
| tenancy      | each sandbox = 1 real `tenants` row + 1 real Zitadel org, same isolation guarantees (RLS + explicit `tenant_id`) as any customer tenant                                                                                                                                                                                                                                                                                                                                                    |
| out of scope | self-serve signup; in-app cross-tenant data/log viewer; auto-deletion of expired data; randomized org _shapes_ (names only); conversion-to-paid automation; support impersonation capability; multiple concurrent platform admins or delegated/scoped platform-admin permissions — single trusted operator model for v1                                                                                                                                                                    |
| perf         | provisioning (~21+ Zitadel calls) shows live progress, not a single long-held request — built as a trackable/resumable job, polled by the UI                                                                                                                                                                                                                                                                                                                                               |
| abuse/quota  | a single `platform_admin` can create at most N concurrently-active (non-deleted) sandboxes; N is a config value, not hardcoded                                                                                                                                                                                                                                                                                                                                                             |
| UI scope     | the prospect-facing side has no sandbox-aware UI of its own — they use the normal tenant admin-ui/login exactly like any customer; "sandbox" is an internal-only concept, invisible to the prospect. **Amended 2026-10-23 (R12):** the one sandbox-driven UI element is the header brand (org logo + name), and it never says or implies "sandbox". **Amended 2026-10-26 (R13):** the login page shows the same brand, but only for a visitor who arrives on that sandbox's own login link |

## §I Interfaces

```
POST   /platform-admin/sandboxes                 -> starts provisioning job, returns job id
GET    /platform-admin/sandboxes/:jobId/progress -> polled by wait-screen {step, total, status}
GET    /platform-admin/sandboxes                 -> list (paginated, ?limit=; returns {data, hasMore})
GET    /platform-admin/sandboxes/:tenantId        -> read metadata (no business data)
GET    /platform-admin/sandboxes/:jobId/handover -> per-account username, email, role + password, for handoff
POST   /platform-admin/sandboxes/:tenantId/reset  -> wipes+reseeds module data, cancels queued jobs (200 on success, 504 RESET_TIMEOUT, 500 RESET_FAILED)
DELETE /platform-admin/sandboxes/:tenantId        -> purges OpenWind data + deletes Zitadel org/accts (200 on success, 504 DELETE_TIMEOUT, 500 DELETE_FAILED)

PATCH  /platform-admin/sandboxes/:tenantId/branding -> { name?, logo? } sets display name / logo; logo: null clears it (R12; 200 {data: view}, 400 invalid input, 404)
GET    /public/org-branding/:key                  -> UNAUTHENTICATED: { data: { name, logo } } for an active sandbox, one identical 404 for every miss (R13)
GET    /me/org                                    -> tenant-scoped (any role): { data: { name, logo } | null } -- null for non-sandbox tenants (R12; exact path settled at T27)

POST   /platform-admin/mfa/request               -> sends a one-time verification code (R1)
POST   /platform-admin/mfa/verify                -> verifies the code, returns this sign-in's MFA session token
POST   /platform-admin/mfa/end                   -> ends the presented MFA session (sign-out)
```

`platform_admin`-reachable response shapes are a **fixed, narrow DTO allow-list** — every response
field returnable to `platform_admin` is enumerated once, centrally, rather than each route
trusting its own author not to over-return. Built: `PlatformAdminSandboxView`
(`packages/db/src/platform-admin-view.ts`: `id`, `name`, `isSandbox`, `createdAt`,
`trialStatus`), produced only by `toPlatformAdminSandboxView()` — every route returns through
this function, never a raw query result.

Sandbox creation payload: `{ orgName, trialDays, modules: string[] }` (modules = which of the 7
core modules get auto-forked+seeded; all 7 remain visible in the catalog regardless).

Key entities:

- `tenants.is_sandbox: boolean`
- `tenants.trial_ends_at: timestamp | null`
- `tenants.created_by_platform_admin: text` (actor id)
- `tenants.login_key: text | null` (R13) -- 16 lowercase hex characters, unique, random, set when a
  sandbox is created (backfilled for older ones), `NULL` for every real tenant, never changed after
  that; the sandbox's login link is `/login?org=<login_key>`. `PlatformAdminSandboxView.loginKey`
  carries it; `platform_admin_role` gets `SELECT (login_key)` and no UPDATE.
- `tenants.logo: text | null` (R12) -- a `data:image/{png,jpeg,webp};base64,` URL, never SVG; added to
  `PlatformAdminSandboxView` (deliberate widening, R2 still holds: it is tenant metadata, not business data)
- A per-platform-admin active-sandbox counter, backing the quota constraint (R11)
- A per-action record (create/delete/reset only — R9) — **done** (Phase 3, T16): dedicated
  `platform_admin_audit_log` table, per ADR-022 Decision 7

## §R Requirements

R1: Platform admin is a distinct, non-tenant-scoped role, issued by Zitadel like every other role.
✓ A Zitadel token carrying `platform_admin` is recognized by the backend without requiring a
`zitadel_org_id` → tenant mapping to exist (the normal tenant-resolution step is skipped for it —
`org_id` is never read for a platform_admin token, by design, not merely unvalidated).
✓ `/platform-admin` is a separate login route from `/login`; successful auth routes to a dedicated
dashboard, never the normal tenant-scoped admin-ui shell.
✓ Logging into `/platform-admin` requires MFA before any sandbox-lifecycle route is reachable.
✓ **(revised 2026-10-07)** MFA is implemented as an OpenWind-owned email one-time-code step, not
Zitadel's own second-factor mechanism — Zitadel's hosted instance for this project has no usable
MFA method (no SMTP configured for OTP-by-email, no SMS gateway, and TOTP is not offered as an
option at all on this instance/plan), discovered during implementation. `POST
/platform-admin/mfa/request` emails a 6-digit code (hashed, never stored in plaintext, 10-minute
TTL, 5-attempt lockout) via OpenWind's own outbound-notification path; `POST
/platform-admin/mfa/verify` checks it and marks the admin verified for 12 hours. Built:
`packages/auth/src/platform-admin-mfa.ts`.
✓ **(revised 2026-10-15, owner decision)** A code is needed on **every** platform-admin sign-in.
A verified code returns a random MFA session token; the verified marker (at most 12 hours) and the
step-up "fresh" marker are keyed by the user id **and** that token's hash, and every
`/platform-admin/*` request must carry the token (`X-Platform-Admin-Mfa`). admin-ui drops it on
every completed sign-in and on sign-out (which also calls `POST /platform-admin/mfa/end`), so a
re-login, a second browser or another device always needs its own code. Previously the marker
was per user id only, so any sign-in within 12 hours of a verified one skipped the code.
✓ The code screen (sign-in page and the reset/delete step-up dialog share it) shows the masked
address the code went to, six digit boxes (paste and autofill supported, submits on the sixth
digit), a countdown to the code's expiry, the resend cooldown, and distinct messages for a wrong
code (with attempts left), an expired code and too many attempts. Wrong-code answers are `422`,
not `401`: the client refreshes and replays any `401`, which spent two attempts per wrong guess.
✓ A documented local-dev bypass for the MFA requirement exists (`PLATFORM_ADMIN_MFA_DEV_BYPASS`),
and the app refuses to start with that bypass enabled while `NODE_ENV=production` (same guarantee
as the existing `DEV_TENANT_ID`/`SKIP_AV_SCAN` pattern). Only the literal value `true` enables it.

R2: Platform admin's powers are limited to sandbox lifecycle only, never business-data access.
✓ Platform admin can create, list, read metadata of, reset, and delete sandboxes.
✓ No route reachable by `platform_admin` returns any sandbox's business data (tickets, org chart
contents, audit entries) — only tenant-level metadata (name, created date, trial status),
enforced structurally by the `PlatformAdminSandboxView` DTO allow-list (§I), not by convention.
✓ At the database layer, `platform_admin_role` (a dedicated, non-superuser, non-BYPASSRLS Postgres
role — ADR-022 Decision 1, Option B) has column-scoped GRANTs on exactly the `tenants` metadata
columns above and zero grants on any business-data table. `app_user`'s membership in this role is
`WITH INHERIT FALSE`, so an ordinary tenant request never passively inherits it.

R3: Creating a sandbox provisions a real, isolated org with a believable team.
✓ A new Zitadel organization is created under the existing shared Zitadel project — no new env
vars/credentials are introduced per sandbox (a dedicated, narrowly-scoped provisioning service
account is used — `ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY`, separate from the existing
read-oriented management credential).
✓ A matching `tenants` row is created with `is_sandbox = true` and the given `trial_ends_at`.
✓ 1 admin + 10–20 real Zitadel accounts are created, following a fixed org template (one shape,
reused every time); names are randomized realistic human names each time, never placeholder
strings.
✓ Username/email collisions (Zitadel uniqueness is instance-wide) are handled by generate-and-retry
until an unused one is accepted — no pre-check/reservation table.
✓ **(revised 2026-10-07, reverses the original forced-password-change criterion)** Every seeded
account is created with `isEmailVerified: true` and no forced password change
(`changeRequired: false` on the Zitadel create-user call). Most of the 10-20 seeded accounts exist
only to populate the org chart and are never logged into; only the 1-2 accounts the platform admin
actually hands off matter, and a prospect wanting a real identity (their own email/name) is a
manual follow-up action, not something provisioning automates. Forcing a password-change screen on
accounts nobody logs into added friction with no benefit.
✓ The org-directory sync (existing feature, unchanged) seeds the chart from this data; the seeded
admin account has no manager and therefore attaches directly under the synthetic root — the top
real position in the chart — using existing org-directory logic with no modification.
✓ **(added 2026-10-21)** The org template is the default department/reporting structure for every
sandbox: three managers (the admin plus two members; Engineering, Sales, Support), two team leads
under each manager, and the remaining members as employees under the leads, each in their
manager's department. Provisioning writes each account's `department`, `title` and `manager_id`
to Zitadel user metadata (after all accounts exist, so manager ids resolve) before the
`syncing_directory` step, so the chart is three levels deep from the first sync. A metadata write
that fails is logged, not fatal; that account sits under the root.
✓ **(added 2026-10-21)** Sandboxes created before that can be back-filled: the dashboard's
per-sandbox actions menu has "Seed org chart" (`POST /platform-admin/sandboxes/:tenantId/seed-org-tree`,
fresh MFA required, 404 for a non-sandbox). It orders the org's accounts by name, applies the same
structure (one shared `sandboxOrgPlacement` function, so new and back-filled sandboxes match),
overwrites each account's `department`/`title`/`manager_id` metadata, and runs the org-directory
sync. Safe to repeat while the org's accounts are unchanged; it overwrites those three keys for
every account in the org. A top-level manager's `manager_id` is removed (explicit null deletes the
key; 2026-10-28), so a re-run after accounts were added or removed no longer leaves a stale manager
behind that chains the whole org under one person. Known limit: the action is logged but not yet recorded in the platform-admin audit
log -- that log's action list is a DB CHECK constraint, so a new action needs a migration
(follow-up, tracked in the PR).
✓ **(added 2026-10-13)** Every handed-over account can sign in: the OpenWind project is granted to
the sandbox org (roles `admin`, `agent`, `user`), the one seeded admin is authorized as `admin`
and every other seeded account as `user`. Without this Zitadel refuses sign-in with APP-asb43 ("at
least one grant on the application"). A failed project grant or admin authorization rolls the
sandbox back; a member that can't be authorized counts as a failed account and is left out of
the handover list.
✓ **(added 2026-10-13)** Each seeded account has a short username, the local part of its email
(e.g. `abigail.smith`, or `abigail.smith1234` when the email needed a suffix), and can sign in
with either the username or the email. This relies on the sandbox orgs' domain policy having
"user loginname must contain org domain" off (checked live), which makes usernames
instance-unique; a clash retries like an email clash. The handover lists username, email and role.
✓ **(added 2026-10-14)** Every seeded account gets its own random password; no two accounts in a
sandbox share one, and none is derived from the username or Zitadel user id (both are visible
to anyone in the org). A clash retry keeps the account's password.

R4: The platform admin chooses which modules arrive pre-populated.
✓ All 7 core modules (`crm`, `helpdesk`, `hrms`, `invoicing`, `procurement`, `projects`,
`reimbursements`) are visible in a sandbox's Modules catalog, same as any normal tenant.
✓ At creation time, the admin selects (checkbox/toggle) which of those 7 get auto-forked into a
live, seeded workflow; unselected ones remain visible/forkable by the prospect but start empty.
✓ **(partly built, #1365)** The create request takes `installCoreModules` (default `true`); `false` skips all
seven and their sample records, and the create dialog has a checkbox for it. Choosing a subset of the seven is
still not built: provisioning installs all of them or none.
✓ Selected modules are seeded with a realistic amount of ticket data across workflow states, not
just one or two records.
✓ Selected modules' automation rules (SLA escalation, notification triggers) are also seeded —
acknowledged as requiring real per-module design, not a generic/free extension of ticket seeding.
✓ **(added 2026-10-14)** Seeded workflows follow the platform's mandatory-field rule: `title` is
the only required custom field, every other field is optional (the create form's Others tab), and
due date / assignee / remark / severity are the built-in ticket fields. Every seeded record has a
realistic title, a due date, a severity, an assignee from the sandbox's seeded accounts and a
remark. The rule lives in the core modules' seed SQL, so it applies to every new install, and a
guard test (`apps/worker/src/core-module-mandatory-fields.test.ts`) keeps it that way.

R5: Provisioning is visible and resumable, not a single fragile long request.
✓ The platform admin sees a wait screen with a live progress indicator (e.g. "creating user
7/20") while a sandbox is created.
✓ Provisioning runs as a trackable job with step-by-step progress persisted as it happens; the
wait-screen polls this job rather than holding one HTTP connection open for the full duration.
✓ A failure partway through records where it got to, rather than leaving no information behind.
✓ On provisioning completion, the platform admin can view/export the seeded accounts with each
account's own password (revised 2026-10-14; was one shared default password), for handing off
to the prospect — this is the actual handover artifact, not just a "done" status (`GET /platform-admin/sandboxes/:jobId/handover`).

Operational note (review finding, PR #913): sandbox provisioning sets bare short usernames (the
email's local part), which Zitadel only accepts while `userLoginMustBeDomain = false` (the
default). It is an instance-level setting, so a deployment that enables it makes provisioning fail
with a username validation error. See the troubleshooting entry in [local-setup](../local-setup.md).

Operational note (review finding, PR #805): the handover artifact (usernames + per-account passwords)
lives in Redis with a 7-day TTL, not a durable DB column — see migration 0137's comment. If a
platform admin misses that window, the endpoint returns 404 ("Handover window has expired"); the
sandbox's Zitadel accounts still exist and are unaffected. Recovery is manual and out-of-band: the
platform admin resets the affected accounts' passwords via the Zitadel console and re-issues
credentials to the prospect directly. There is no in-app re-issue flow — re-running provisioning
would create a second, duplicate org, and extending the Redis TTL after the fact is not supported.

R6: Trial expiry stops everything for that tenant, without deleting data.
✓ `trial_ends_at` is stored per tenant.
✓ Every login attempt, every authenticated API request, and every background job touching a
tenant-scoped resource checks "is now past this tenant's `trial_ends_at`?" directly — no
separate scheduled job flips a precomputed status flag.
✓ Past expiry: login is refused; background jobs for that tenant (sync, schedule-rule ticket
creation, SLA timers, notification dispatch) no-op.
✓ **(2026-10-15)** "Login is refused" has two halves. Zitadel's password step knows nothing about
trials and still succeeds; OpenWind then answers every request with `403 TENANT_TRIAL_EXPIRED`
(`TENANT_SUSPENDED` for a suspended tenant). admin-ui treats either code as the end of the
session: it signs the user out at once and `/login` says why ("Your trial has ended. Contact us
to continue using OpenWind."), rather than showing an app shell whose every request fails. The
tenant's status and trial date are cached for up to 30 s, so ending a trial takes effect within
that window.
✓ Sandbox data is never auto-deleted on expiry — it persists until an explicit delete action.
✓ **(2026-10-19, #996)** "No-op" means dropped, not delayed. A background job that finds the trial over logs a
warning and completes; nothing replays it when the trial is extended. In practice: a file whose antivirus scan was
still queued when the trial ended stays `pending` until it is uploaded again, and an export or notification that
was queued stays undone (the admin can request it again). Requests are refused at the API during a lapse, so
nothing new is queued for the tenant.
✓ **(2026-10-19, #996)** Schedule rules are the exception to "dropped": the tick leaves a rule of an ended trial
untouched (its `next_fire_at` does not advance and no execution row is written), so on reactivation it is long
overdue and goes through its normal catch-up policy (ADR-017). `catch_up: false` writes audited skip rows for the
most recent missed fires; `catch_up: true` creates tickets for the most recent missed fires, at most
`SCHEDULE_CATCH_UP_MAX` per rule (default 24, maximum 100). The burst is therefore bounded, but a long-expired
sandbox extended with `catch_up: true` rules can receive up to that many tickets per rule at once.
✓ **(2026-10-19, #996)** While the trial is over, each tick (every `SCHEDULE_TICK_INTERVAL_SECONDS`, default 60)
re-reads the tenant's due rules and logs one warning for the tenant; the tick summary reports them as
`skippedIneligible`, separate from `skipped` (missed fires dropped by catch-up).

R6a **(added 2026-10-12, extended 2026-10-13; owner decisions)**: The platform admin can extend a
sandbox's trial (reactivating an expired one) or end it immediately.
✓ Extend adds N days (1–365) to the later of the current trial end and now: a running trial gets
N more days; an expired or unset one runs N days from now, which reactivates it — login and
background work resume with no other step, since R6's check is a fresh timestamp comparison.
Concurrent extends stack: the new end is computed from the stored value inside one UPDATE.
✓ End sets `trial_ends_at` to now, only for a trial that is currently running: the sandbox then
behaves exactly like an expired trial (R6) — no login, background jobs no-op, no data deleted —
until extended again. Ending a sandbox with no trial, or one already over, is refused (409
`NO_ACTIVE_TRIAL`) and changes nothing, so End can never create an expired trial.
✓ Both apply immediately: the auth layer's cached trial timestamp is invalidated.
✓ Sandboxes only, enforced in the database: `platform_admin_role` gets EXECUTE on two functions
(migration 0142, extend and end) that update only active `is_sandbox` rows, never an UPDATE grant
on `tenants`.
A non-sandbox, unknown or being-deleted tenant id returns 404 and changes nothing.
✓ Each change is recorded in `platform_admin_audit_log` as `sandbox.trial_changed` (extend) or
`sandbox.trial_ended` (end) (R9), in the same transaction as the change, so a change never
commits without its record.
✓ The dashboard lists sandboxes only — regular tenants never appear (R2 unchanged).

R7: Reset returns a sandbox to a clean working state without disturbing its identity.
✓ Resetting a sandbox wipes and re-seeds only module/business data (tickets, workflow instances,
automation-execution history) — org chart, accounts, and credentials are untouched.
✓ Any pending queued background work for that tenant (scheduled notifications, automation
follow-ups) is cancelled as part of reset — nothing fires afterward referencing wiped data.
✓ Concurrent lifecycle actions on the same sandbox cannot interleave: if reset and delete (or two
of the same action) are triggered on the same tenant while one is already in progress, the second
request is rejected (409 or equivalent), enforced by a per-sandbox lock (status column or
advisory lock), not left to the UI to avoid double-submitting.

R8: Deleting a sandbox removes it from both OpenWind and the identity provider.
✓ Delete purges the tenant's OpenWind data via the same mechanism used for GDPR tenant erasure
(`apps/worker/src/tenant-purge.ts`), behind an explicit confirmation step.
✓ Delete also removes the corresponding Zitadel organization and every account under it — no
orphaned Zitadel accounts survive a deleted sandbox.

R9: A simple record exists of completed platform-admin actions; failed attempts are not logged.
✓ Creating, deleting, or resetting a sandbox (successfully) produces a record of who did it, which
sandbox, and when. **Done** (T16) — a dedicated, tenant-id-less `platform_admin_audit_log` table
(ADR-022 Decision 7), since the existing tenant-scoped `admin_audit_log` cannot hold this
(platform-admin actions don't resolve to a single tenant the way every other audit entry does).
✓ A failed or abandoned creation attempt produces no separate audit record (the admin already saw
it live via R5's progress UI); failures surface through normal error-tracking/ops tooling only.

R10: Internal tooling can distinguish sandboxes from real tenants.
✓ `tenants.is_sandbox` exists and is set `true` for every sandbox, `false`/absent for real tenants.
✓ Internal usage/reporting dashboards can filter on this flag (verifying this doesn't require new
dashboard work in this spec — just that the flag is queryable).

R11: A single platform admin cannot create unbounded sandboxes.
✓ A configurable per-platform-admin cap on concurrently-active (non-deleted) sandboxes exists;
exceeding it returns a clear error, not a silent failure or partial provisioning attempt.
✓ The cap is a config value (`PLATFORM_ADMIN_MAX_ACTIVE_SANDBOXES`), not hardcoded in route logic.

R12 **(added 2026-10-23; owner request)**: A sandbox shows its own name and logo in the header of its
users' app, and the platform admin can edit both.
✓ Platform admin can set a sandbox's display name (1–100 chars after trimming) and its logo, or
clear the logo. The name is the existing `tenants.name`; the Zitadel org name and the tenant slug
are not changed.
✓ A logo is PNG, JPEG or WebP, at most 100 KB decoded, supplied as a data URL. The server checks
the declared type against the file's own leading bytes and rejects anything else (SVG included)
with `400`, the platform-admin routes' invalid-input status; the client checks the same limits first so the admin sees the reason before upload.
✓ Sandboxes only, enforced in the database: `platform_admin_role` gets EXECUTE on one function
(a new migration) that updates only active `is_sandbox` rows, never an UPDATE grant on
`tenants` (R6a's pattern). A non-sandbox, unknown or being-deleted tenant id returns 404 and
changes nothing. `platform_admin_role` also gets `SELECT (logo)`, nothing wider.
✓ Each change is recorded in `platform_admin_audit_log` as `sandbox.branding_changed` (R9), in the
same transaction as the change. The row holds no name or logo content. Needs the sign-in's verified
MFA flag, not a fresh code (same tier as trial changes).
✓ Any user of that sandbox (admin, agent, user) sees, left of the page title beside the hamburger,
the org logo, or when none is set a tile with the initials of the org name (same rule as
`initials()` for people), followed by the org name, in place of the OpenWind icon and wordmark. A
change shows within five minutes: `GET /me/org` is cached privately for 300 s (`Cache-Control: private, max-age=300`). No push.
✓ Non-sandbox tenants, the login page and the platform-admin dashboard keep the OpenWind brand. The
tenant endpoint returns nothing for a non-sandbox tenant, and never an `isSandbox` flag, so the
prospect UI can't tell it is a sandbox.
✓ While the brand is loading nothing wrong flashes: a sandbox user never sees "OpenWind" and then
the org name. If the lookup fails, the header falls back to the OpenWind brand and the app stays
usable. A broken logo image falls back to the initials tile.
✓ Reset (R7) keeps the name and logo; delete (R8) leaves none behind, the purge clears the logo on
the tombstone row.

R13 **(added 2026-10-26; owner request; keyed on a random login key 2026-10-27; blank fallback
2026-10-28)**: A sandbox's own login link shows its name and logo on the login page; every other way
of reaching the login page shows no brand at all, neither an org nor OpenWind.
✓ `/login?org=<key>`, where `<key>` is the sandbox's login key, for an active sandbox shows that
sandbox's logo (or, with none set, the initials tile of its name) and its name at the top left of the
login page, shows its name in the card's breadcrumb ("<name> / Sign in"), and sets the browser tab
title to its name. Nothing else on the page changes, and sign-in works exactly as before.
✓ Without a valid match the login page carries no brand: no logo or icon and no name at the top left,
the card's breadcrumb reads just "Sign in", and the browser tab title is "Sign in". That covers plain
`/login` (which makes no lookup) and every miss: a missing, malformed or unknown key, a real
(non-sandbox) tenant, a suspended or deleted sandbox, a slow or failed lookup, and a rate-limited one.
The visitor cannot tell the cases apart, and the page never shows "OpenWind" or any other name there.
The app learns the org after sign-in from `GET /me/org` (R12). The one thing this browser remembers
is the login key of the last sandbox link that matched (2026-10-28, owner request), and only so that
signing out, an idle logout or an expired session lands the person back on their own organisation's
link: a plain `/login` visit then goes on to `/login?org=<key>`. The key is stored in the browser only
(nothing server-side), is checked against the same 16-hex format on every read, and a mistyped or
unknown link is never remembered.
✓ While a lookup runs the page shows no brand either (it never flashes a name before the answer), and
the sign-in button never waits on it. A hit then fills in the brand, breadcrumb and tab title.
✓ The login key is a random value, not derived from the org's name or anything else a visitor could
guess: 16 lowercase hex characters (64 bits, 60 of them random), generated when the sandbox is created
and stored on the tenant row with a unique index and a database CHECK on its format. Existing sandboxes
get one in the same migration. It never changes, so a handed-over link stays valid through renames and
logo edits (R12). Real tenants have none.
✓ The lookup is unauthenticated and returns exactly `{ name, logo }` for an `active` `is_sandbox`
tenant whose login key matches. It never returns `isSandbox`, a tenant id, a status, the key or any
other column. Every miss, including a key that fails validation, is the same `404` with the same body,
and a malformed key is refused before the database is read.
✓ Its own per-IP limit, in a bucket separate from the `/auth` class (10 per minute, shared with
sign-in), so a flood of lookups can neither lock a visitor out of signing in nor be hidden inside that
bucket. The limit is a config value (`RATE_LIMIT_PUBLIC_BRANDING_PER_MIN`, default 30), not hardcoded.
A Redis outage lets the request through, as ADR-013's limiter already does.
✓ A hit is cacheable for 60 s (`Cache-Control: public, max-age=60`); a miss is never cached
(`no-store`), so a sandbox created a moment ago works at once. A name or logo edit (R12) shows on the
login link within that minute.
✓ The platform admin gets the link. `loginKey` is on the sandbox view (R2: tenant metadata, not
business data) and `platform_admin_role` gains `SELECT (login_key)` and nothing wider; the earlier
`SELECT (slug)` grant (migration 0161) is revoked, since nothing reads the slug any more. The
dashboard row menu and the detail panel offer a copyable `<origin>/login?org=<login_key>`, and the
handover CSV, the clipboard text and the creation reveal include the same link.
✓ Accepted risks (security review, 2026-10-26, low): the per-IP key trusts `X-Real-IP` and
`X-Forwarded-For` only when `TRUST_PROXY` says to, as the global limiter already does, and falls back
to one shared `unknown` bucket when the peer address is unavailable; a flood then turns the brand off
for everyone, never sign-in. A link that leaks cannot yet be revoked: regenerating a sandbox's key is
a follow-up. The earlier readable-slug risk (guessing `<name>-<4 digits>`) is gone with the key.
The key sits in the visitor's address bar, history and bookmarks, and is sent to the page's own server
only; the login page sets no explicit `Referrer-Policy`, so the browser default
(`strict-origin-when-cross-origin`) keeps the query string off cross-origin requests, and a
`same-origin` policy at the proxy is optional hardening. A purged sandbox's tombstone row keeps its
key: the lookup answers only `active` sandboxes, the key holds no personal data, and clearing it
would need a further grant for the purge role. A sandbox name with control or bidirectional
characters would show in the tab title and breadcrumb; only a platform admin can set it, and
stripping them at write time is a follow-up.
✓ Out of scope: branding Zitadel's own hosted sign-in screen (the visitor still sees Zitadel's after
pressing sign-in; per-org Zitadel branding is a separate follow-up), a vanity domain or subdomain,
branding any page other than `/login`, and regenerating or revoking a login key.

## §V Invariants

- A `platform_admin`-authenticated request never resolves to, or is scoped by, any single tenant's
  `tenant_id` the way every other role's request is — it is cross-tenant by design, and every route
  it can reach must be explicitly reviewed for this (`/security-review` mandatory, no exceptions).
- No route reachable by `platform_admin` ever returns a sandbox's business data — only lifecycle
  metadata. This is the single invariant the entire risk-containment argument for this role rests
  on; enforced structurally via the `PlatformAdminSandboxView` DTO allow-list (§I) and the
  database-layer column-scoped GRANT (R2) — two independent layers, not one.
- Trial-expiry status is always computed live from `trial_ends_at` at the moment of check — never
  cached/stored as a separate boolean that could go stale relative to the timestamp.
- A sandbox's seeded accounts are real, working Zitadel accounts subject to the same uniqueness and
  policy rules as any real customer's accounts — never a parallel/fake identity mechanism.
- `app_user`'s membership in `platform_admin_role` is always `WITH INHERIT FALSE` — an ordinary
  tenant-scoped session must never passively inherit platform_admin's privileges; any future
  widening of `platform_admin_role`'s grants is reviewed against this invariant specifically.
- Exactly one lifecycle action (reset/delete) may be in flight per sandbox tenant at a time.
- A Redis outage or error while checking platform-admin MFA verification always fails closed
  (denies access) — never fails open.
- Platform-admin MFA verification belongs to one sign-in, never to the account: a request counts as
  verified only with the MFA session token that sign-in's code produced, and a new sign-in never
  inherits a previous one's token.
- Sandbox reset and delete need an MFA code verified within `PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS`
  (default 300, bounded 60–900) on top of the sign-in's verified flag; list, read, create and trial
  changes need only the verified flag. A Redis error is "not fresh". The window is a config value,
  never a constant in route or auth code. (ADR-022 Decision 10, #865)
- A token carrying `platform_admin` never obtains a tenant context, on any entry point: tenant
  `requireAuth` rejects it with `403 PLATFORM_ADMIN_TENANT_ACCESS_DENIED` before tenant
  resolution, `extractAuthContext` returns null for it (the WebSocket's only path), and the
  admin-ui tenant shell redirects it before any tenant request fires. Holds even when the same
  account also has a tenant role — platform_admin is a separate identity (R1). (B3)
- Every module that constructs a BullMQ `Worker` is imported by the worker entry point —
  enforced by `apps/worker/src/worker-entry-wiring.test.ts`. (B4)
- A sandbox logo is only ever a raster data URL, rendered through an `<img>` and never as markup;
  SVG is rejected at the database CHECK as well as the route. The tenant `GET /me/org` filters on
  the caller's own `tenant_id` explicitly -- `tenants` has no RLS, so there is no second layer to
  lean on. (R12)
- The unauthenticated brand lookup never lets a caller tell an unknown key from a real tenant, a
  non-active sandbox or a malformed key (one `404`, one body), never returns more than `name` and
  `logo`, validates the key before the database is read, and is rate limited in a bucket of its own.
  The login key is random and unrelated to any name, never changes, and is never returned by any
  tenant-facing route. The login page draws the logo only through an `<img>`, and shows no brand text (no org name, no
  product name) unless a lookup matched. (R13)

## §T Tasks

**Blocking, not a Claude task:** human-authored ADR (ADR-022) for the `platform_admin` cross-tenant
role. Stage 1 does not start until this ADR is accepted (currently: changes requested, see
ADR-022-sandboxing.md's review history).

### Phase 1 — Foundation — ✅ implemented; T5 verified against a live Zitadel 2026-12-07, #915 (PR1, `feat/sandbox-01-platform-admin-foundation`, not yet raised pending ADR acceptance)

| id  | task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | status                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| T1  | `tenants.is_sandbox`/`trial_ends_at`/`created_by_platform_admin` columns + `platform_admin_role`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | done                    |
| T2  | Auth: recognize `platform_admin` claim, skip tenant-resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | done                    |
| T3  | `/platform-admin` auth: MFA (OpenWind email-OTP, revised) + production-guarded dev bypass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | done                    |
| T4  | Dedicated provisioning service-account credential (config + loader)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | done                    |
| T5  | Zitadel password-policy spike — **done 2026-12-07 (#915)**, verified on a throwaway Zitadel **v4.15.1** (the version in `scripts/zitadel-compose-template.yml`), default instance settings. `generateSandboxPassword`: the default complexity policy is min length 8 with upper, lower, number and symbol; 60 of 60 generated passwords were accepted by `POST /v2/users/human`, and a weak control (`abc`) was refused with 400 "Password is too short", so the policy is enforced. `isConflictResponse`: a duplicate org name and a duplicate username (also in a second org) both answer HTTP 409 with the gRPC body `code: 6` ("already taken" / "User already exists"), so the 409 branch is the one that fires; the `code: 6` and message branches stayed as a fallback and were not exercised. **One mismatch:** a duplicate email in the same org is accepted (200); only usernames are unique, instance-wide. Provisioning derives the username from the email's local part, so the retry still triggers on the only clash that exists; the code comments that said emails are unique were corrected. A tenant password policy stricter than the default (a longer minimum) is not covered | done                    |
| T19 | `PlatformAdminSandboxView` DTO + shared response helper — **wired up** (PR12, `feat/sandbox-11-list-endpoint`): the DTO existed but no route read through it until now. New `GET /platform-admin/sandboxes` (list, newest-first) and `GET /platform-admin/sandboxes/:tenantId` (single, 404 for non-sandbox/missing) resolve the backend prerequisite T17's dashboard needed but wasn't itself scoped to build.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | done                    |
| T20 | Per-platform-admin active-sandbox cap (config + check helper)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | done                    |
| T22 | Per-sandbox lifecycle-action lock                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | todo (moved to Phase 3) |

### Phase 2 — Provisioning

| id  | task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | depends |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| T6  | Fixed org template + randomized realistic-name generator + hit-and-retry collision handling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | T4, T5  |
| T7  | Provisioning job: create org, create accounts (isEmailVerified: true, changeRequired: false per R3), trigger org-directory sync                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | T6      |
| T8  | Trackable job progress persistence + polling endpoint (R5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | T7      |
| T21 | Handover endpoint: seeded accounts + per-account passwords (R5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | T7      |
| T9  | Module-seed data across workflow states, per selectable core module — **done** (PR7, `feat/sandbox-06-module-data-seeding`). "Per selectable core module" resolved as "all 7 core modules, always" for now (no modules-selection field added to `CreateSandboxSchema`; deferred to the Phase 3 dashboard, T17, which has an actual UI for it). Module install was not previously wired into sandbox provisioning at all -- this PR added both `sandbox-module-install.ts` (installs the 7 core modules' schema/workflow/automation-rule seed SQL, since the worker can't import `apps/api`'s `ModuleService`) and `sandbox-module-data-seed.ts` (seeds 4-5 real records per module across its real workflow states, driven by actual `executeTransition` calls, actor `"system"`). Outbox rows the seeding produces are marked delivered immediately so the automation worker never fires real notifications/webhooks against the fabricated data. | T7      |
| T10 | Per-module automation-rule seeding (split per module if effort runs long) — **done** (PR4, `feat/sandbox-04-automation-rule-seeding`) — implemented ahead of/independent of T9: it extends the existing raw-SQL seed pattern (already shipped for helpdesk/tender/vendor-approval) to the remaining 6 core modules, which needed no module-data seeding to land first                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | T9      |
| T11 | Retry-vs-rollback decision + implementation for partial provisioning failure — **done** (PR5, `feat/sandbox-05-provisioning-rollback`). Decision: automatic rollback, not retry or manual-only cleanup. On any failure, `processSandboxProvisioningJob` deletes the Zitadel org if one was created (Zitadel's v2 `DeleteOrganization` cascades to delete every account under it, so no per-account cleanup is needed) and then deletes the `tenants` row — but only after a successful org deletion, so a failed org deletion leaves the tenant row + its `zitadel_org_id` in place as a manual-cleanup breadcrumb rather than destroying that trail. The failure audit entry's `rolledBack` field records which case occurred.                                                                                                                                                                                                                    | T8      |

### Phase 3 — Lifecycle & Admin Surface

| id  | task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | depends                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| T12 | Trial-expiry check: login path + per-request middleware + background-job guard (R6) — **done** (PR8, `feat/sandbox-07-trial-expiry`). `requireAuth` (both the API-key and JWT branches, `packages/auth/src/middleware.ts`) now returns `TENANT_TRIAL_EXPIRED` (403) when `trial_ends_at` has passed — computed fresh against `Date.now()` on every request, never a cached boolean (only the immutable raw timestamp itself may be cached, via a `tenant-status-cache.ts` extension). The new `isTenantTrialActive()` helper is also wired into the 3 background workers that already filter tenants by status for ongoing work (`org-directory-sync-scheduler`, `retention-archival`, `usage-metering`); `tenant-purge.ts` is untouched (only processes already-deleted tenants). Other workers (SLA timers, notification dispatch, schedule-tick, automation-worker) are a documented, deferred follow-up, not silently incomplete.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | T1                     |
| T22 | Per-sandbox lifecycle-action lock (status column or advisory lock) — **resolved without new code**: `acquireTenantAdvisoryLock` (`packages/db/src/client.ts`) already exists and is the idiomatic pattern this codebase uses for exactly this "at most one in-flight per tenant" shape (see `packages/org-directory/src/sync.ts`'s existing use of it, and that code's own doc comment explaining why an advisory lock was chosen over a row/status-column lock — no stale-lock-on-crash problem). T13/T15 will call `acquireTenantAdvisoryLock(tenantId, "sandbox-lifecycle")` directly when they're built; no schema change or standalone PR needed for T22 itself.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | T1                     |
| T23 | Step-up MFA for reset and delete (ADR-022 Decision 10, first compensating control) — **done** (#865). A successful `/mfa/verify` also sets a per-admin Redis marker lasting `PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS`; `requireFreshMfa()` (packages/auth) sits after `requirePlatformAdmin()` on the reset and delete routes and answers `403 MFA_REAUTH_REQUIRED` without it, fail-closed. admin-ui opens a code dialog and retries the action once verified. `/mfa/request` enforces a per-admin resend cooldown (`PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS`, default 30; `429` with `Retry-After`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | T13, T15, T22          |
| T13 | Reset: wipe+reseed module data, cancel queued background work (R7) — **done** (PR10, `feat/sandbox-09-reset`). New `RESET_TENANT_TABLES` list in `apps/worker/src/sandbox-reset-worker.ts` deletes only instance-level business data (entity instances, `workflow_events` history, `automation_executions`, notifications/outbox, labels/tags/alerts/access-requests, attachments/files, saved views, schedule executions, idempotency keys) -- deliberately NOT module CONFIG (`entity_types`/`workflows`/`workflow_states`/`workflow_transitions`/`automation_rules`, reseeded against as-is, never recreated) and NOT org/account identity (teams, on-call, `tenant_users`, `api_keys`, `installed_plugins`, `schedule_rules`, the `tenants` row itself). Reseed re-runs `seedAllModulesData` against `tenants.config.installed_modules` (T9's own bookkeeping) -- no module reinstall. Queued-but-not-yet-processed jobs for the tenant are cancelled across `automationQueue`/`slaQueue`/`dueDateQueue`/`dueDateApproachingQueue` (waiting/delayed only, never active) before reseeding. `POST /platform-admin/sandboxes/:tenantId/reset` acquires the shared `sandbox-lifecycle` advisory lock (T22) before enqueueing and holds it for the job's full duration by awaiting completion (`BullMQ waitUntilFinished`) rather than polling -- deliberately no separate progress endpoint, since the API process holds the lock connection open across the single request/response instead. New migration 0138 + `packages/audit` additions for `sandbox.reset_completed`/`.failed`, mirroring 0136's pattern for provisioning. | T9, T10, T22           |
| T14 | Confirm `tenant-purge.ts` behavior matches "delete this org's data" — **done** (PR9, `feat/sandbox-08-tenant-purge-confirm`). Confirmed: `tenant-purge.ts` already performs a genuine hard-delete across ~36 tables, uniformly regardless of `is_sandbox` (no special-casing — grepped, none exists), with one justified, spec-sanctioned exception (`admin_audit_log` anonymized in place, R9). It's production-wired via `scheduleTenantDeletion`, not dead code. `sandbox_provisioning_jobs` is intentionally excluded from the purge/erasure tables (keyed by `result_tenant_id`, platform-level bookkeeping with no PII, per migration 0137's own comment) — not an oversight. One real gap found and closed: the sandbox handover Redis key was never explicitly cleared on purge, relying solely on its 7-day TTL — `deleteSandboxHandoverCredentials()` is now called as part of the purge flow. Two items explicitly left for T15: (a) no delete-tenant route exists yet that a platform_admin can call for a sandbox; (b) the default 30-day deletion delay (`scheduleTenantDeletion`) is tuned for GDPR real-tenant erasure, not throwaway sandboxes — T15 should decide whether sandbox deletion needs its own immediate/short-delay path.                                                                                                                                                                                                                                                                                                                                                                            | —                      |
| T15 | Delete: also remove the Zitadel org + accounts (R8) — **done** (PR11, `feat/sandbox-10-delete`). New `apps/worker/src/sandbox-delete-worker.ts`: acquires the `sandbox-lifecycle` lock itself (T22, applying the same corrected pattern as T13's review fix from the start), deletes the Zitadel org via `deleteOrg()` if one exists (its own failure does not block OpenWind-side cleanup -- the `tenants` row survives purge as a tombstone with `zitadelOrgId` preserved as a manual-cleanup breadcrumb either way), then flips `tenants.status` to `deleted` with `deletionScheduledAt = now` and enqueues an immediate (`delay: 0`) job on the existing `tenant-purge` queue -- resolving T14's open item (b) by reusing the unmodified, already-trusted purge worker rather than duplicating its logic or inventing a second delay model. `POST /platform-admin/sandboxes/:tenantId/delete` follows the same fast-pre-check-then-worker-owns-the-lock pattern T13 was corrected to use. New migration 0139 + `packages/audit` additions for `sandbox.delete_completed`/`.failed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | T14, T22               |
| T16 | Platform-admin audit trail (R9) — **done** (PR15, `feat/sandbox-14-platform-admin-audit-log`). New `platform_admin_audit_log` table (migration 0141), implementing ADR-022 Decision 7's leading option exactly: no `tenant_id`, no RLS (platform-level, not tenant data), `actor_sub`/`action`/`target_tenant_id`/`created_at` only, `platform_admin_role` granted `SELECT` only (written by the sandbox lifecycle workers on the privileged `db` connection). Because it carries no `tenant_id` column, neither erasure-coverage guard scans it (same reasoning already established for `sandbox_provisioning_jobs` in migration 0137) — no purge/erasure wiring needed. `recordPlatformAdminAction`/`listPlatformAdminAuditLog` (`@platform/db`) are called from `sandbox-{provisioning,reset,delete}-worker.ts` alongside each flow's existing `admin_audit_log` write, on the success path only (R9: failed/abandoned attempts are never recorded here, visible live via the progress UI instead). `GET /platform-admin/audit-log` (keyset-paginated by `created_at`, newest first) is the read surface, gated behind `requirePlatformAdmin` like every other route in this tree.                                                                                                                                                                                                                                                                                                                                                                                                                                             | —                      |
| T17 | Platform-admin dashboard (create, list, status, reset, delete, handover view) — **done** (slice 1: PR13, `feat/sandbox-12-platform-admin-login`; slice 2: PR14, `feat/sandbox-13-platform-admin-sandboxes-ui`). Slice 1: login/MFA/route-guard shell -- `/platform-admin/login` (reuses the existing Zitadel OIDC sign-in unchanged; `platform_admin` surfaces through the same roles-claim parsing `usePermissions()`/`extractPlatformAdminContext` already use), `/platform-admin/mfa`, `RequirePlatformAdmin`/`RequirePlatformAdminMfa` guards, mounted entirely outside the tenant `<Authenticated>`/`Layout` shell; also fixed `pages/callback.tsx`, which previously always routed to the tenant `/dashboard` regardless of role. Slice 2: `/platform-admin/dashboard` now lists every sandbox (`GET /platform-admin/sandboxes`, T19) in a table with a manual refresh; a create modal collects org name/trial days, polls `GET .../:jobId/progress` every 2s, and on completion shows a one-time handover reveal (`GET .../:jobId/handover`); each row has Reset/Delete actions behind the shared `ConfirmDeleteDialog`, reporting failures via the global `showAlert` banner rather than the dialog's own (non-functional, per a timing quirk in Radix's `AlertDialogAction`-driven dismissal discovered and worked around during implementation) `errorMessage` prop. A 409 `LIFECYCLE_ACTION_IN_PROGRESS` response gets a specific "already in progress" message rather than a generic error.                                                                                                                           | T8, T12, T13, T15, T21 |
| T18 | `/security-review`: cross-tenant write path, RLS/GUC interaction, MFA, DTO allow-list, quota, lock                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | T17                    |

phase gate: all unit + integration tests pass before advancing to next phase; isolation tests
required in every phase touching tenant-scoped data or new routes.

### Phase 4 — Sandbox branding (R12) — ✅ implemented (branch `feat/sandbox-branding`, PR pending)

| id  | task                                                                                                                                                                                                                                                                                                                     | depends  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| T24 | Migration (next free number, 0155 at time of writing (0154 is claimed by #1063); renumber if upstream took it): `tenants.logo` + CHECK (raster data-URL prefix, length cap); `platform_admin_set_sandbox_branding` SECURITY DEFINER function; `GRANT SELECT (logo)`; widen audit action CHECK; down migration — **done** | —        |
| T25 | `@platform/db`: `setSandboxBranding` (audit row + role switch in one transaction, like `runSandboxTrialFunction`), `sandbox.branding_changed` action, `logo` on `PlatformAdminSandboxView`/row; unit tests — **done**                                                                                                    | T24      |
| T26 | `PATCH /platform-admin/sandboxes/:tenantId/branding`: Zod, name trim/length, logo type + magic-byte + size check, 400/404; register in the platform-admin router; tests — **done**                                                                                                                                       | T25      |
| T27 | Tenant `GET /me/org` (explicit `WHERE id = tenantId`, sandbox-only, no `isSandbox` in the response) + tests — **done**                                                                                                                                                                                                   | T24      |
| T28 | Tenant purge clears `logo` on the tombstone row (check the purge role's grant on `tenants`); worker test — **done**                                                                                                                                                                                                      | T24      |
| T29 | admin-ui platform-admin: "Edit branding" row action + dialog (name, logo pick with preview and initials fallback, remove logo, client-side limits) + activity-timeline label for the new action; tests — **done**                                                                                                        | T26      |
| T30 | admin-ui header: org-brand hook + `layout.tsx` brand block (logo or initials tile + name, no-flash loading, error and broken-image fallbacks, mobile keeps icon only like `.logo-text`); tests in `layout.test.tsx` — **done**                                                                                           | T27      |
| T31 | Isolation tests: function refuses a non-sandbox and a deleting tenant; `platform_admin_role` has no direct UPDATE on `tenants`; `/me/org` never returns another tenant's brand; reset keeps branding — **done**                                                                                                          | T26, T27 |
| T32 | `/security-review` (new route, new tenant-readable surface, user-supplied image stored and re-served), then docs: week-log, tracker row — **done**                                                                                                                                                                       | T31      |

Decided for v1 (open to revisit): (a) **logo at creation** — v1 sets the name when creating and the logo only
via Edit afterwards, rather than threading image bytes through the provisioning job; (b) **Zitadel
org name** is left as the creation name, so it can drift from the display name; (c) data-URL storage
in the `tenants` row (read on every header load) instead of `@platform/files`, accepted for a 100 KB
cap and revisited if branding is ever extended to real tenants.

From the R12 reviews, all low: (d) _resolved in review:_ `GET /me/org` carries `Cache-Control: private, max-age=300`, so a
logo of up to ~140 KB is not re-sent on every page load; (e) the platform-admin list returns each row's logo (up to 100 rows by default),
so a `hasLogo` flag on the list and the image only on the detail view would shrink it; (f) a CSP, if
one is ever added to the frontend, must allow `img-src data:` or logos stop rendering; (g) _resolved in review:_ #1063 merged, and migration 0155 is
journaled at idx 155, after 0154 (`migration-journal.test.ts` guards the order).

### Phase 5 — Login-page branding (R13) — ✅ implemented (the slug in its link is replaced by Phase 6's login key) (branch `feat/login-org-branding`, PR opens after #1077 merges)

Dependency: needs `tenants.logo` and the name edit from Phase 4 (PR #1077). Built on a local branch
off `feat/sandbox-branding`; the PR is opened only after #1077 merges, replaying these commits with
`git rebase --onto upstream/main <#1077 tip>`.

| id  | task                                                                                                                                                                                                                                                         | depends  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| T33 | Migration (next free number after 0155): `GRANT SELECT (slug) ON tenants TO platform_admin_role`; down migration — **done**                                                                                                                                  | —        |
| T34 | `@platform/db` + platform-admin routes: `slug` on `PlatformAdminSandboxView`/row and every select that feeds it (list, detail, branding); unit tests; update the pinned field list in the list isolation test — **done**                                     | T33      |
| T35 | `GET /public/org-branding/:slug`: Zod slug schema, explicit `status = 'active' AND is_sandbox` filter, identical 404, cache headers, own per-IP limiter + `RATE_LIMIT_PUBLIC_BRANDING_PER_MIN` in `@platform/config`; tests — **done**                       | T33      |
| T36 | Handover response carries the sandbox's slug (read as `platform_admin_role`); route test — **done**                                                                                                                                                          | T34      |
| T37 | admin-ui login page: read `?org=`, look up, show logo/initials + name, hidden-while-loading, generic fallback on every miss, no lookup without `org`; tests — **done**                                                                                       | T35      |
| T38 | admin-ui platform-admin: copyable login link in the row menu and detail panel; link in the handover CSV, clipboard text and creation reveal (CSV escaping kept); tests — **done**                                                                            | T34, T36 |
| T39 | Isolation tests: identical 404 for unknown, malformed, non-sandbox, suspended and deleted; response keys are exactly `name` and `logo`; `platform_admin_role` reads `slug` but still not `config`/`plan`; limiter bucket is separate from `/auth` — **done** | T35, T34 |
| T40 | `/security-review` (new unauthenticated route that reads tenant data), then docs: week-log, tracker row — **done**                                                                                                                                           | T39      |

### Phase 6 — Login key instead of the slug (R13, revised 2026-10-27) — ✅ implemented (branch `feat/login-org-branding`, PR opens after #1077 merges)

Replaces the readable slug in `/login?org=` with a random login key, and brands the login card's
breadcrumb and the browser tab title. Same branch and PR as Phase 5 (`feat/login-org-branding`).

| id  | task                                                                                                                                                                                                                                                                          | depends  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| T41 | Migration (next free number after 0156): `tenants.login_key` text, unique index, CHECK `^[0-9a-f]{16}$`, backfill every existing sandbox from `gen_random_uuid()`, `GRANT SELECT (login_key)` and `REVOKE SELECT (slug)` for `platform_admin_role`; down migration — **done** | —        |
| T42 | Sandbox provisioning worker generates the key when it creates the tenant row; worker test — **done**                                                                                                                                                                          | T41      |
| T43 | `@platform/db` + platform-admin routes: `loginKey` replaces `slug` on the view, row and every select that feeds it; handover response carries `loginKey`; unit tests; pinned field list in the list isolation test — **done**                                                 | T41      |
| T44 | `GET /public/org-branding/:key`: key schema, lookup by `login_key` with the explicit `status`/`is_sandbox` filter, same 404s and headers; unit and isolation tests updated — **done**                                                                                         | T41      |
| T45 | admin-ui platform-admin: `loginLink(loginKey)`, row menu, detail panel, creation reveal, CSV and clipboard; tests — **done**                                                                                                                                                  | T43      |
| T46 | admin-ui login page: validate `?org=` as a key, brand the card breadcrumb and the tab title (held while loading, restored on leaving); tests — **done**                                                                                                                       | T44      |
| T47 | Isolation tests: key unique and format CHECK, real tenants have none, backfill covers every sandbox, `platform_admin_role` reads `login_key` and no longer `slug`, no UPDATE on it — **done**                                                                                 | T41, T44 |
| T48 | `/security-review`, then docs: week-log, tracker, this spec — **done**                                                                                                                                                                                                        | T47      |

### Phase 7 — Blank login page without a match (R13, revised 2026-10-28) — ✅ implemented (branch `feat/login-org-branding`, PR opens after #1077 merges)

Same branch and PR as Phases 5 and 6 (`feat/login-org-branding`).

| id  | task                                                                                                                                                                                                                                                                                                                                                              | depends |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| T49 | admin-ui login page: render no top-left brand unless a lookup matched (no OpenWind icon or wordmark on plain `/login`, on a miss or while loading); breadcrumb reads "Sign in" without a match and "<name> / Sign in" with one; tab title "Sign in" without a match, the name with one, restored on leaving; drop the now-unused `login.brandName` use — **done** | —       |
| T50 | Login page and hook tests: no brand on plain `/login`, on every miss kind and while loading; brand, breadcrumb and title on a hit; no "OpenWind" text anywhere in the page's brand areas — **done**                                                                                                                                                               | T49     |
| T51 | Docs: week-log, tracker, this spec; `/review` of the diff (UI-only, no new route, table or grant, so no new security review) — **done**                                                                                                                                                                                                                           | T50     |

## §O Operations — OTP delivery failure and break-glass (#801)

The MFA code goes out by email, so an email outage affects the admin's ability to verify.

- **Code did not arrive:** request another from the code dialog or `/platform-admin/mfa`. A new
  code replaces the old one and is valid for `PLATFORM_ADMIN_MFA_CODE_TTL_SECONDS` (default 600), with `PLATFORM_ADMIN_MFA_MAX_VERIFY_ATTEMPTS` attempts (default 5). The verified session lasts `PLATFORM_ADMIN_MFA_VERIFIED_TTL_SECONDS` (default 43200, #929). Resends are limited to one
  per `PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS` (default 30) per admin; the UI shows the countdown
  and a too-early request gets `429` with `Retry-After`.
- **Already verified in this sign-in:** list, read, create and trial changes keep working while email
  is down. Only reset and delete need a fresh code, so they wait until delivery recovers. A new
  sign-in needs a code, so signing out during an email outage locks the admin out until it recovers.
- **Break-glass, operator only:** an operator with Redis access can set the marker directly. The key
  is per sign-in: `platform-admin:mfa:fresh:<zitadel user id>:<sha256 hex of the MFA session token>`
  (the token is in the admin's browser storage, `openwind.platformAdminMfaSession`), for example
  `SET platform-admin:mfa:fresh:<user id>:<hash> 1 EX 300`. This skips the email step by
  design, so use it only to unblock a stuck destructive action during an email outage and note it in
  the incident log. It is the same trust level as direct database access, which an operator with Redis
  access already has.
- **Lost verify response (accepted):** a step-up verify ends the session's old token before the
  browser receives the new one. If that response is lost (timeout, dropped connection), the page
  holds an ended token and the code is spent; a reload goes back through `/platform-admin/mfa`.
- A completed sign-in also ends the previous sign-in's token on the server; a session that expires
  only drops it locally (the server no longer accepts that session), and its marker lapses on its own.
- Signing out ends that sign-in's MFA session at once (`POST /platform-admin/mfa/end`). A kill switch
  for every session of a suspected-compromised account is still not built (ADR-022 Decision 10).

## §B Bugs / Backprop Log

| id  | what failed                                                                                                                                                                             | root cause                                                                                                                                                                             | promoted to §V?                                                                                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | ADR-022 review (PrabhuVijit) found `GRANT platform_admin_role TO app_user` without `WITH INHERIT FALSE` would let every ordinary tenant session passively inherit the role's privileges | Postgres role membership is additive/inheriting by default; the migration's own comment claimed "zero privileges by construction" but the GRANT statement didn't actually enforce that | Yes — added to §V                                                                                                                                                                                       |
| B2  | TOTP MFA (originally planned, R1) turned out to be unimplementable                                                                                                                      | This Zitadel hosted instance has no SMTP, no SMS gateway, and doesn't offer TOTP as an option at all                                                                                   | No — this is a security-design trade-off, recorded as ADR-022 Decision 10, not just a bug log entry                                                                                                     |
| B3  | Manual testing: a platform_admin landed in the tenant admin-ui shell, and `/entity-types`, `/modules`, `/dashboard/my-view` returned 200 to its token (breaks R1/R2)                    | Tenant `requireAuth`/`extractAuthContext` and the tenant UI shell accepted any valid token; only role-gated routes refused it. The DTO + GRANT layers only cover `/platform-admin/*`   | Yes — added to §V                                                                                                                                                                                       |
| B4  | PR #838 review: sandbox reset and delete jobs were never processed outside unit tests                                                                                                   | Neither worker module was imported by `apps/worker/src/index.ts`; tests call `processSandbox*Job` directly, so nothing exercised the wiring                                            | Yes — added to §V                                                                                                                                                                                       |
| B5  | Manual testing: `PLATFORM_ADMIN_MFA_DEV_BYPASS=false` left the MFA bypass on                                                                                                            | `z.coerce.boolean()` reads any non-empty string, including `"false"`, as true                                                                                                          | No — fixed: only the literal `true` enables it                                                                                                                                                          |
| B6  | A wrong MFA code used two of the five attempts                                                                                                                                          | Wrong codes answered `401`; the client refreshes its token and replays every `401`, so the same code was checked twice                                                                 | No — fixed: wrong-code answers are `422`                                                                                                                                                                |
| B7  | Signing out and back in (or signing in elsewhere) within 12 hours skipped the MFA code                                                                                                  | The verified marker was keyed by user id only, so it belonged to the account rather than the sign-in                                                                                   | Yes — added to §V (verification belongs to one sign-in)                                                                                                                                                 |
| B8  | `POST /platform-admin/sandboxes` returned generic 500 when Redis and DB failed together (#816)                                                                                          | Cleanup `db.delete()` in the enqueue catch block lacked its own try/catch, masking the intended 503 `ENQUEUE_FAILED`                                                                   | No — fixed: cleanup delete is guarded and returns 503                                                                                                                                                   |
| B9  | Keyset pagination on `platform_admin_audit_log` skipped rows on equal timestamps (#894)                                                                                                 | Keyset pagination compared `created_at` only; concurrent or same-microsecond inserts lacked a secondary order key                                                                      | No — fixed: uses `(created_at DESC, id DESC)` composite cursor                                                                                                                                          |
| B10 | Reset/delete routes returned 500 on BullMQ timeout, prompting 409 conflict on retry (#864)                                                                                              | `job.waitUntilFinished` TTL expiration was caught in the same block as worker failures, returning 500 instead of 504                                                                   | No — fixed: distinguishes 504 `DELETE_TIMEOUT` / `RESET_TIMEOUT` from 500 job failures                                                                                                                  |
| B11 | API-key `requireAuth` path lacked regression test coverage for sandbox trial expiry (#831)                                                                                              | The JWT path was tested in `middleware.test.ts` but the API-key branch had no dedicated test verifying 403 `TENANT_TRIAL_EXPIRED`                                                      | No — test-only, the code was already correct: regression tests added for expired, future, and null trials                                                                                               |
| B12 | Dashboard refresh lacked unmount cleanup and stale-response sequence guard (#846, #876 follow-up)                                                                                       | `refresh()` in `dashboard.tsx` ran unguarded across unmount and StrictMode remounts, permitting stale out-of-order overwrites                                                          | No — fixed: `isMountedRef` and sequence tracking discard superseded or unmounted fetches                                                                                                                |
| B13 | `sandboxes-list.test.ts` and `middleware.test.ts` re-implemented security DTO and role functions inline (#871, #897)                                                                    | Wholesale module mocks duplicated `toPlatformAdminSandboxView` and `isPlatformAdminToken`, creating silent drift risks from upstream schemas/claims                                    | No — fixed: uses `importOriginal` to run the real `toPlatformAdminSandboxView` from `@platform/db` (`sandboxes-list.test.ts`) and the real `isPlatformAdminToken` from `jwks.js` (`middleware.test.ts`) |
| B14 | `RejectPlatformAdmin` and switch-account lacked explicit test coverage for failure branches (#896, #924)                                                                                | Permissions load errors (fail-open) and switch-account redirect rejection had no unit tests verifying fail-open rendering and error UI reset                                           | No — test-only, characterisation of behaviour the code already had: tests added in `reject-platform-admin.test.tsx` and `login.test.tsx`                                                                |
| B15 | Seed automation rules coverage guard bypassed `conditions` and `trigger_config` validation (#827)                                                                                       | Regex only captured array-shaped jsonb (`actions`), allowing invalid condition operators or trigger-scoping keys to ship silently into tenant seeds                                    | No — fixed: validates all seed rules against `TriggerTypeSchema`, `TRIGGER_CONFIG_SCHEMAS`, and `ConditionTreeSchema`                                                                                   |
| B16 | Worker entry point wiring test used a static 3-worker array instead of dynamic discovery (#866)                                                                                         | Hardcoded `expect.arrayContaining([...])` was prone to maintenance drift as new worker modules were added to the worker pool                                                           | No — fixed: dynamically discovers and checks all worker modules in `apps/worker/src`                                                                                                                    |

---

_spec is source of truth — update as decisions are made._
