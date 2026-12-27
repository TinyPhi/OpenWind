# ADR-022: Platform Admin — Cross-Tenant Sandbox Lifecycle Role

**Status:** Accepted (2026-12-08, repo owner; the decision is recorded on PR #1245) for Decisions 1 to 10 and for Amendment 1 below (decisions recorded on PR #1245). The sandbox lifecycle this ADR covers has shipped.
**Date:** 2026-10-06
**Deciders:** Tushar Sharma (Engineering Lead). Reviewed by: @PrabhuVijit.
**Related to:** ADR-001 (multitenancy/RLS — this role is the first intentional exception to
"every request resolves to exactly one tenant"), ADR-004 (config-first — unaffected, no module
code involved), ADR-013 (unified rate-limiting strategy), `docs/specs/multi-org-sandbox.md` (the
spec this ADR unblocks).
**Supersedes:** —
**Superseded by:** —
**Amended by:** Amendment 1 (2026-12-08), Amendment 2 (2026-12-23, accepted 2026-12-23) and Amendment 3 (2026-12-27, accepted 2026-12-27), at the end of this document

---

## Context

### Problem — sandbox provisioning needs a role no customer tenant should ever have

The Multi-Org Sandbox System (spec: `docs/specs/multi-org-sandbox.md`) lets an internal operator
spin up, reset and delete on-demand trial organizations for prospects. Every existing role in
OpenWind (`admin`, `agent`, `user`) is tenant-scoped: a token carries (or resolves to) exactly one
`tenant_id`, and every query, RLS policy and route assumes that. This feature needs an operator
who can act _across_ tenants — create a new one, read lifecycle metadata about several, delete
one — without ever being scoped to any single tenant's business data.

No such role exists today. This is new architectural surface, not a variation on an existing
pattern, which is why CLAUDE.md requires a dedicated ADR before any code lands.

### What's already decided (not open for re-litigation here)

Settled across three `/interview-me` rounds and an external review from @PrabhuVijit:

- Platform admin is issued by Zitadel as a role claim, same OIDC mechanism as every other role.
- Dedicated `/platform-admin` login route, separate dashboard, required MFA (Decision 10 records
  the mechanism change from the originally planned Zitadel TOTP to an OpenWind-owned email OTP,
  and the security trade-off that change accepts).
- Powers limited to: create / list / read-metadata / reset / delete sandboxes. Never business
  data (tickets, org chart contents, audit entries).
- `tenants.is_sandbox` flags sandboxes for internal tooling.
- Full detail: `docs/specs/multi-org-sandbox.md` (now present in this repo — see Decision 4).

### What THIS ADR must actually decide

How does a `platform_admin` request reach Postgres and read/write across tenants, given RLS is
enforced via `SET LOCAL ROLE app_user` plus a tenant-scoped GUC (`packages/db/src/client.ts`)?

---

## Decision

### Decision 1 — RLS / cross-tenant write mechanism

**Option B** — a separate, narrowly-scoped Postgres role (`platform_admin_role`) used only by
`platform_admin`-reachable routes, with column-level GRANTs on exactly the lifecycle-metadata
columns of `tenants` (name, created_at, is_sandbox, trial_ends_at) and no SELECT/INSERT/UPDATE
grant on any business-data table (entity_instances, workflow tables, audit tables, etc.) at all.

No new RLS policy logic is added to existing tables. The guarantee comes from Postgres GRANT
permissions, not from a policy condition that has to be remembered per table.

**Why, over an RLS-policy-condition approach (Option A):** route separation (a dedicated
`/platform-admin/*` route tree, never shared with `admin`/`user` routes) already prevents the
wrong _role_ from hitting the wrong _route_. This decision is the layer underneath that: it
prevents a bug in a platform-admin route's own code from accidentally reading business data
anyway. A GRANT-level restriction fails with a hard database permission error in that case,
regardless of what the route code intended. An RLS-policy-condition approach would instead
depend on every table's policy correctly excluding platform-admin by omission — safe by default
today, but more fragile over time as new tables get added by copying existing policies as
templates.

**Cost accepted:** a second Postgres role/connection pattern, and every future metadata field
exposed to platform-admin needs its own explicit GRANT rather than falling out of the existing
tenant-scoped query path for free.

**Implemented** (PR1, `feat/sandbox-01-platform-admin-foundation`): migration
`0135_platform_admin_sandbox_columns.sql` creates `platform_admin_role` with
`NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`, column-scoped `GRANT SELECT` on
exactly `id, name, created_at, is_sandbox, trial_ends_at, created_by_platform_admin`, and
`GRANT platform_admin_role TO app_user WITH INHERIT FALSE` — the `WITH INHERIT FALSE` is
load-bearing: a plain `GRANT` (no inherit clause) would have let every ordinary tenant-scoped
`app_user` session passively inherit `platform_admin_role`'s privileges with no `SET ROLE` at
all, found and fixed during security review. Regression-guarded by
`apps/api/tests/isolation/platform-admin-role.isolation.test.ts` against a real Postgres
(confirms the role cannot SELECT from `entity_instances`, cannot SELECT a non-allow-listed
`tenants` column, and that the inherit flag is `false`).

**Process note (review feedback):** this and every "Implemented" note below describes the
intended design and names the PR that built it; it is not itself the verification. The named PR
(`feat/sandbox-01-platform-admin-foundation`) is raised and reviewed on its own merits once this
ADR is accepted — if its implementation changes before merge, the PR review (not this ADR) is
where that discrepancy is caught. This ADR gates what the design must guarantee, not a snapshot
of unreviewed code.

### Decision 2 — Where the role claim is recognized in the auth path

**Resolved: Option B.** `org_id` is never read for a `platform_admin` token — not validated,
not rejected, simply never consulted. `packages/auth`'s `extractPlatformAdminContext`
(`packages/auth/src/jwks.ts`) builds the platform-admin identity from `sub` and the
`platform_admin` project-role claim only; it has no `tenantId` or `orgId` field at all (see
`PlatformAdminAuthContext` in `packages/auth/src/types.ts`), so there is no code path that could
accidentally key off a spoofed `org_id` value. `requirePlatformAdminIdentity`/`requirePlatformAdmin`
(`packages/auth/src/middleware.ts`) are built on a separate code path from `requireAuth`
entirely — tenant-resolution (`lookupTenantIdByOrgId`) is never called, not bypassed inside a
shared function.

### Decision 3 — Response-shape containment

**Resolved and implemented.** Every `platform_admin`-reachable route returns through
`PlatformAdminSandboxView` (`packages/db/src/platform-admin-view.ts`), built only by
`toPlatformAdminSandboxView()` — never a direct Drizzle query-result passthrough. The type is a
fixed allow-list (`id`, `name`, `isSandbox`, `createdAt`, `trialStatus`); widening it is itself
the explicit, reviewable act that widening platform_admin's visibility requires. Verified by
`apps/api/src/routes/platform-admin/session.test.ts`, which asserts the response never carries a
`tenantId` field.

### Decision 4 — Sign-off that the spec's invariants are sufficient

`docs/specs/multi-org-sandbox.md` now exists in this repo (added alongside this revision,
resolving the prior review's blocker that this ADR referenced a non-existent file). Its §V states
the invariants this ADR's acceptance signs off on; enumerated here directly so this ADR is
self-contained for `/security-review`, per review feedback:

- A `platform_admin`-authenticated request never resolves to, or is scoped by, any single
  tenant's `tenant_id`.
- No route reachable by `platform_admin` ever returns business data — only lifecycle metadata,
  enforced by both the DTO allow-list (Decision 3) and the database-layer GRANT (Decision 1) —
  two independent layers, not one.
- Trial-expiry status is always computed live from `trial_ends_at`, never cached as a stale
  boolean.
- A sandbox's seeded accounts are real, working Zitadel accounts — never a parallel/fake identity
  mechanism.
- `app_user`'s membership in `platform_admin_role` is always `WITH INHERIT FALSE`.
- Exactly one lifecycle action (reset/delete) may be in flight per sandbox tenant at a time.
- A Redis outage or error while checking platform-admin MFA verification always fails closed.

### Decision 5 — Connection pool / role-switching pattern

**Resolved.** No second connection string or pool. `packages/db/src/middleware.ts`'s
`withPlatformAdminContext()` issues `SET LOCAL ROLE platform_admin_role` inside a transaction on
the same pool `withTenantContext` already uses (mirrors the existing `setOutboxSweeperRole`/
`setScheduleSweeperRole` pattern for other narrowly-scoped roles in this codebase). Every
`platform_admin`-reachable route must read through this helper, never the plain `db` export or
`withTenantContext` — using plain `db` would run as whatever role owns the pool connection
(often a superuser in local/dev), bypassing the restriction entirely.

### Decision 6 — SECURITY DEFINER exposure

`platform_admin_role` is granted no `EXECUTE` on any function, `SECURITY DEFINER` or otherwise —
only the column-scoped `SELECT` on `tenants` described in Decision 1. This repo does not
currently define any `SECURITY DEFINER` function reachable from the `public` schema that
`platform_admin_role` has `USAGE` on (it has schema `USAGE`, not blanket execute rights). Any
future migration granting `platform_admin_role` `EXECUTE` on a function must be reviewed against
this decision specifically — a `SECURITY DEFINER` function's privileges aren't bounded by the
caller's own GRANTs.

### Decision 7 — Audit trail for cross-tenant platform-admin actions

**Implemented (updated 2026-12-08): `platform_admin_audit_log`, migration 0141, `packages/db/src/schema/platform.ts`.** The text below is the design as it stood before the table was built. The existing `admin_audit_log` is
tenant-scoped (every row requires a `tenant_id`); a platform-admin action doesn't resolve to one
tenant the way every other audited action does (most clearly for a failed-or-in-progress create,
which has no tenant yet). Leading option (per review feedback, not yet built): a dedicated
`platform_admin_audit_log` table — `actor_sub` (Zitadel user id), `action`
(`sandbox.created`/`sandbox.deleted`/`sandbox.reset`), `target_tenant_id`, `created_at`. No RLS
(it is platform-level, not tenant data); readable only by `platform_admin`-reachable routes
guarded the same way as every other route in this role's surface. Per the spec's R9, only
_completed_ actions are recorded — a failed or abandoned attempt is visible to the platform admin
live via the provisioning-progress UI (R5), not duplicated into a separate audit entry. This
decision must be finalized before T16 is implemented; recorded here as an open item rather than a
silent gap.

> **Note (2026-12-23).** The audit table was finalised and built as `platform_admin_audit_log` (migration 0141). The paragraph above is kept as the design record.

### Decision 8 — Rate limiting on `/platform-admin/*`

Two independent layers, consistent with ADR-013's unified rate-limiting strategy: the global
per-IP `rateLimit()` middleware (mounted on `*`, `apps/api/src/app.ts`) applies to every
`/platform-admin/*` route same as any other route, and `platform-admin-mfa.ts`'s own
`MAX_VERIFY_ATTEMPTS = 5`-within-a-10-minute-TTL caps brute-force guessing against one admin's
OTP specifically (a per-IP limit alone wouldn't stop distributed guessing against one target).
No additional per-operation rate limit (e.g. a cap on sandbox deletions per minute) exists yet —
tracked as a Phase 3 consideration alongside T16's audit trail, not a Phase 1 blocker since a
compromised session's blast radius is already bounded by R11's per-admin sandbox quota.

### Decision 9 — "Reset" is defined in the spec, cross-referenced here

Per `docs/specs/multi-org-sandbox.md` R7: reset wipes and re-seeds only module/business data
(tickets, workflow instances, automation-execution history) — org chart, accounts, and
credentials are untouched. It is not a `DROP CASCADE` or a full re-provision. Concurrent
reset/delete on the same sandbox is rejected (409), not interleaved, enforced by a per-sandbox
lock (§V, Decision 4's enumerated invariants) — T22 in the spec, implemented with
`acquireTenantAdvisoryLock(tenantId, "sandbox-lifecycle")` rather than a status column.

### Decision 10 — MFA mechanism change (Zitadel TOTP → OpenWind email OTP) and verification-window justification

**Context for the change.** The original plan was Zitadel-enforced TOTP. During implementation
this turned out to be unimplementable on this project's hosted Zitadel instance/plan: no SMTP
configured (rules out OTP-by-email at the IdP level), no SMS gateway, and TOTP is not offered as
an enrollment option at all. This is a platform constraint, not a design preference — confirmed
by direct testing against the live instance before committing to the alternative below.

**Decision.** MFA for `/platform-admin` is implemented as an OpenWind-owned, application-layer
one-time-code step, independent of Zitadel's own second-factor support: `POST
/platform-admin/mfa/request` emails a 6-digit code; `POST /platform-admin/mfa/verify` checks it
and marks the admin verified for one sign-in (see below). Built:
`packages/auth/src/platform-admin-mfa.ts`.

**Security trade-off, stated explicitly (review finding A).** This is a materially weaker
second-factor design than TOTP. TOTP is device-bound and never transits the network after
enrollment; an email OTP depends on the security of the admin's email account and the delivery
channel, and is defeated if either is compromised or intercepted. We accept this trade-off for v1
on the current hosted Zitadel plan, with the following mitigations as the compensating controls:

- The code is hashed at rest (SHA-256) — never stored or logged in plaintext.
- 10-minute TTL on the code itself.
- 5-attempt lockout per code (`MAX_VERIFY_ATTEMPTS`), closing the brute-force window, plus a
  per-admin count of wrong codes across codes (`MAX_FAILED_VERIFIES`, 5 within 30 minutes) so
  requesting a new code cannot reset the guess budget (#947).
- A per-admin resend cooldown (`PLATFORM_ADMIN_MFA_RESEND_COOLDOWN_SECONDS`, default 30).
- A Redis outage or error while checking verification state always fails closed (denies access),
  never fails open (§V) — an availability problem on our side can never become an auth bypass.
- The outbound email path is OpenWind's own existing notification infrastructure, not a new
  untested delivery mechanism.

**Future path.** If the Zitadel plan/instance is upgraded to support TOTP or another IdP-native
second factor, migrating `/platform-admin` to it is the expected follow-up — this decision is not
a permanent rejection of IdP-enforced MFA, it is an accepted interim position forced by the
current hosted instance's capabilities.

**Amended 2026-10-19 (#984, #947): verification belongs to one sign-in.** A correct code returns
a random MFA session token, and the verified and fresh markers are keyed by
`userId + sha256(sessionToken)`, so a second browser or device holding only the admin's password or
access token never inherits another session's verification. A completed sign-in ends the previous
sign-in's token, sign-out ends it at once (`POST /platform-admin/mfa/end`), and a session that
expires lapses on its own. There is no cross-session window: every sign-in needs its own code. The
12-hour figure below is now only the upper bound on a single sign-in's verification
(`VERIFIED_TTL_SECONDS`), and the justification that follows is kept as written for that bound.

**Verification-window justification (review finding B).** The 12-hour verification window is
unusually long for the single highest-privilege role in the system (the one role that can delete
tenants), and is deliberately shorter-lived protections are the norm for comparable privileged
step-up flows elsewhere. It is justified here by the operating model, not left as an oversight:
`platform_admin` is a single-trusted-operator role (§C) used in bursts across a working day —
creating a sandbox ahead of a demo, checking on it, resetting it, handing it off — rather than a
single discrete transaction the way a payment confirmation is. Re-requiring a fresh OTP on every
lifecycle call would add friction with no corresponding benefit for this threat model.

This is a deliberate choice, not an unqualified one — two concrete compensating controls apply
specifically to the most destructive actions:

- **Reset and delete require re-verification regardless of the 12-hour window.** A fresh,
  successful `POST /platform-admin/mfa/verify` call is required immediately before a reset or
  delete is accepted — the 12-hour verified flag unlocks read/list/create, not the two
  irreversible-data operations. Implemented (spec T23, #865, #925): `requireFreshMfa()` follows
  `requirePlatformAdmin()` on both routes and answers `403 MFA_REAUTH_REQUIRED` unless a verify
  succeeded within `PLATFORM_ADMIN_MFA_FRESH_WINDOW_SECONDS` (default 300, bounded 60-900),
  failing closed on a Redis error. It is separate from the per-sandbox lifecycle lock (T22).
- **Code not delivered (#801).** If the email does not arrive, the admin requests another code. A
  new code replaces the old one, with a fresh 10 minutes and 5 attempts, limited to one request per
  resend cooldown. Repeated delivery failures point at the outbound notification path, not at the
  platform-admin flow. Spec §O has the full procedure, including what keeps working during an email
  outage and the operator break-glass step.
- **No standing invalidation mechanism for a suspected-compromised session exists yet** — if a
  platform_admin believes their session is compromised, the operational mitigation today is
  revoking the Zitadel session/token directly (existing IdP-level capability), not a
  feature-specific kill switch. A dedicated invalidation endpoint is a reasonable Phase 3
  addition but is not required to accept this ADR.

**Storage backend (review finding F).** Both the hashed OTP (10-minute TTL) and the
verified-session flag (12-hour TTL at most) are stored in Redis, the OTP keyed per platform-admin
user id and the verified flag per user id and MFA session token (see the amendment above) — not
Postgres. This is why §V's "Redis outage fails closed" invariant covers both the request and
verify paths: a Redis outage after a successful `/mfa/verify` call but before the 12-hour flag
would be durably set manifests as "admin must re-authenticate," never as "admin is treated as
verified when they are not."

**Seeded-account credential pattern (review finding D).** R3/R5's seeded accounts (10-20 per
sandbox, `changeRequired: false`) share a predictable, template-based password pattern by design
— this is an accepted trade-off, not an oversight, because a sandbox contains no real customer
data and most of those accounts exist only to populate the org chart and are never logged into.
The 1-2 accounts actually handed off to a prospect are the only ones expected to be used, and a
prospect who wants a unique real identity is expected to change the credential themselves (a
manual follow-up, not something provisioning automates — see spec R3). This acceptance is scoped
strictly to sandbox tenants (`is_sandbox = true`); it must never be read as precedent for any
real customer tenant's credential policy.

---

## Consequences

**Enables:** Phase 1 of `docs/specs/multi-org-sandbox.md` — already implemented (PR1,
`feat/sandbox-01-platform-admin-foundation`) can be raised as a real PR once this ADR is
accepted. Phase 2/3 work (provisioning, lifecycle, dashboard, audit trail) starts only after
Decision 7 (audit trail) is finalized, not automatically on this ADR's acceptance.

**Risk if mechanism is under-specified:** this is the single highest-risk element of the whole
feature — the one piece of code allowed to deliberately cross the tenant-isolation boundary every
other ADR in this repo treats as absolute. `/security-review` has already run once against PR1's
implementation and found one real issue (the `WITH INHERIT FALSE` gap, Decision 1) — fixed and
regression-tested before commit. A second `/security-review` ran against Phase 2's provisioning
job (PR2, `feat/sandbox-02-org-template-and-provisioning-job`) and found and fixed two further
issues: an audit-coverage gap on org-creation/tenant-insert failure, and a missing per-operation
rate-limit override on the provisioning route (narrower than Decision 8's general treatment,
folded into that PR rather than this ADR since it's route-specific implementation detail, not a
new architectural decision).

**Follow-up:** `/spec-tasks` runs for real against `docs/specs/multi-org-sandbox.md` once this
ADR is accepted, to freeze Phase 2's plan-lock.

> **Note (2026-12-23).** The ADR is accepted and the sandbox lifecycle has shipped (see Status). The "Enables" and "Follow-up" paragraphs above describe the order of work at the time. Amendment 1's implementation is tracked by #1261, still open.

---

## Alternatives considered

| alternative                                                                           | rejected because                                                                                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Give `platform_admin` the normal `admin` role plus a special tenant_id sentinel value | Still fundamentally tenant-scoped machinery bent sideways; every RLS policy and route would need to special-case the sentinel                           |
| A separate microservice/admin tool outside the main API                               | Doubles the auth surface, duplicates the Zitadel integration, complicates "works identically local + server"                                            |
| Let `platform_admin` read business data too, just log it heavily                      | R2's limitation to lifecycle-only metadata was a deliberate scope cut to keep blast radius small; logging a bigger power is weaker than not granting it |

---

## Amendment 1 (2026-12-08): demo packs — pack selection, persona grants, sandbox-only history dating

**Status:** Accepted (owner, 2026-12-08, all six decisions, [comment on #1245](https://github.com/TinyPhi/OpenWind/pull/1245#issuecomment-7516558578)). It changes this ADR's trust model (column grants, an `agent` grant for persona accounts, direct date updates on sandbox rows) and `/security-review` is required when it is implemented, and the history-shift UPDATE must be guarded in code to `is_sandbox` tenants. Tracked by #1261.

**Amends:** the trust model of Decisions 1 and 3 (column grants, response shape) and Decision 9 (what reset re-seeds). Spec: `docs/specs/demo-packs.md` (lands with the demo-packs pull request; not yet on `main`).

### Context

A demo pack is a declarative bundle (seed SQL for configuration, a data plan, personas, a demo script) that makes a sandbox tenant look like a real business for a prospect. Packs are applied today by a worker CLI (`demo:apply`, `demo:verify`) that needs no schema or API change. Letting a platform admin choose a pack when creating or resetting a sandbox, and having reset re-apply it, does change this ADR's surface.

### Decision 1 — pack selection is recorded on the tenant, behind column grants

`tenants` gains `demo_pack` (text, nullable) and `demo_pack_version` (text, nullable). Writes to `tenants` go through `tenant_lifecycle_role` (migration 0143), which already holds table-level INSERT, so provisioning can set both at creation with no new grant; changing the pack of an existing sandbox would add column-level UPDATE on these two columns to that role. `platform_admin_role` is read-only on `tenants` (SELECT on named columns only) and receives SELECT on these two columns for the response, nothing more. Decision 1's column list above is out of date: as measured on 2026-12-08 the role can read `id`, `name`, `status`, `created_at`, `is_sandbox`, `trial_ends_at`, `login_key`, `logo` and `created_by_platform_admin`, plus `platform_admin_audit_log` and `sandbox_provisioning_jobs`, and no business-data table. The platform-admin sandbox DTO allow-list (Decision 3) gains `demoPack` and `demoPackVersion`. No business-data grant is added: R2 of `multi-org-sandbox.md` still holds, and a platform admin cannot read a pack's data through any new path.

### Decision 2 — create and reset take an optional pack id

`createSandbox` and reset accept an optional pack id from the packs installed on the host (`DEMO_PACKS_DIR`). Reset wipes business data as Decision 9 defines it, then re-applies the tenant's recorded pack. Reset keeps module configuration (entity types, workflows, states, transitions, automation rules) and every org and account table (teams, services, on-call schedules, notification policies, tenant users, schedule rules, org directory), so a pack's configuration SQL must be idempotent and its teams, services and schedule rules are matched by name.

### Decision 3 — the pack runs as the tenant, never as `platform_admin_role`

The apply step runs in the worker. Its configuration SQL runs first, idempotently, in its own tenant-scoped transaction. Everything else (personas, teams, services, on-call, schedule rules, automation rules and the records themselves) runs in one tenant transaction through the entity and workflow engines as the system actor, so a failure leaves no half-applied data. It refuses any tenant that is not `is_sandbox`. Pack configuration SQL may reference only the `'{TENANT_ID}'` placeholder, must be idempotent, and is rejected by a denylist lint (role changes, `set_config`, DDL, grants, `copy`, file functions, `do` blocks). Config SQL may also not hard-code a UUID. Pack files are linted for e-mail addresses, phone-looking numbers and a local name denylist, and packs hold synthetic data only.

### Decision 4 — persona accounts may hold `agent`

Provisioning today authorizes sandbox accounts as `admin` or `user` only, while pack workflows gate transitions to `admin` and `agent`. A pack names personas with role `admin`, `agent` or `user`, and provisioning authorizes a persona account as `agent` through the existing `authorizeUser` call. Default seeded accounts are unchanged. No new role is introduced.

### Decision 5 — history is dated into the past on sandbox tenants only

A pack must show cases that are weeks old. The workflow event log is append-only (0147), so after the engine creates and moves a record the apply step shifts `entity_instances.created_at`, `due_date` and `updated_at` into the past with a direct UPDATE. Events keep the time of loading. This is a deliberate, narrow exception to "the engine writes all state", allowed only because the tenant is a sandbox. The record detail page shows a neutral "Sample record" notice on a History tab whose first event is more than an hour after the record's own created date. It is derived from the record's dates and never shows on a record created live.

### Decision 6 — where packs live

Packs are local files, gitignored (`/demo-packs/`), until a pack is promoted into `modules/` under ADR-020 and ADR-005 as a module. Nothing in `modules/` changes by this amendment.

### Consequences

- One schema change (two nullable columns), one DTO change, one provisioning change (the `agent` grant).
- Reset becomes a wipe followed by a re-apply, so a failed apply leaves a sandbox with config but no data; the provisioning progress UI must show it.
- Until this amendment is implemented, the CLI remains the only apply path and nothing here is required for laptop demos.

---

## Amendment 2 (2026-12-23): solution packs — configuration for real tenants

**Status:** Accepted (owner, 2026-12-23: approval is acceptance; [decision comment](https://github.com/TinyPhi/OpenWind/pull/1458#issuecomment-7999686645)), with [owner's answers](https://github.com/TinyPhi/OpenWind/pull/1458#issuecomment-7998061449). Drafted at the owner's instruction from decision D11 of the inspection
module spec (PR #1442). Nothing here is built yet.

**Amends:** the trust model of Amendment 1. Amendment 1 lets a pack run only on sandbox tenants; this one lets a
second kind of pack, which carries configuration only, run on a real tenant.

### Context

Demo packs make a sandbox look like a business. The inspection module and the other vertical content (railway,
telecom) need the opposite: the same pack format delivering entity types, workflows, rules, schedule rules and
views to a real customer's tenant, repeatably, by platform staff, with no demo data. Today
`apps/worker/src/demo-pack/apply.ts` refuses any tenant that is not a sandbox, writes demo records and personas,
marks every outbox row it writes as delivered so that no automation or notification fires, and expects a reset
first. Hand-configuring each customer is not repeatable.

### Decision 1 — A pack has a mode: `demo` (the default) or `solution`

`pack.json` gains `mode: "demo" | "solution"`. A pack without the field is a demo pack, so nothing that exists
today changes. One loader, one validator and one lint serve both modes.

### Decision 2 — A solution pack is configuration only, additive, and never wipes

- It applies only to a non-sandbox tenant named explicitly. It refuses a sandbox, and a demo pack still refuses
  a real tenant.
- It contains configuration only: entity types, workflows, automation rules, schedule rules and view configs.
  It carries no demo records and no personas.
- It never wipes or resets. Applying it is additive and idempotent.
- Automations are live, because the point is a working tenant. Applying configuration writes no records, so no
  event fires from the apply itself. A pack's schedule rules count from the apply time: the apply sets each rule's
  `next_fire_at` from then, so none fires on the next tick for a date already past.

### Decision 3 — A version row per tenant and pack makes re-apply a no-op

A new tenant-scoped table, `tenant_pack_versions`, records which pack and version were last fully applied to a
tenant, by analogy with `tenant_module_versions` (migration 0182). Applying the same version again does
nothing. An upgrade adds rows. A later version may also update a row it created, found by its stable key, but only if the row is unchanged since apply; a row the tenant has edited is refused and reported, never overwritten. A bad pack is backed out by a new version that switches its rules off (owner decision, Q-3). The table
carries a row-level security policy, an explicit `tenant_id` filter in every query, and an analytics exclusion
annotation.

### Decision 4 — Who applies, and the audit entry

Platform staff apply a solution pack, through the worker CLI or a platform-admin route. A tenant admin never
does. Every apply writes an audit entry naming who applied it, the pack, the version and the tenant. The pack
still runs as the tenant, never as `platform_admin_role` (Amendment 1, Decision 3). The apply command also names a
tenant admin as the owner of the workflows and rules the pack creates, as a module install makes the installing
admin the owner (ADR-006), so the tenant has a person who can administer them. The entry is also written to the
tenant's own `admin_audit_log`, so the customer's admins see what platform staff changed.

### Decision 5 — The trust model is unchanged; only the sandbox check changes

Pack SQL is trusted code, reviewed like a seed and kept in a private repository, never written by a tenant
admin. The same lint applies to both modes: no role or session change, no `DO` block, no grants, no `COPY`. The
same guard prepended to every config file applies: `current_user = 'app_user'` and the `app.tenant_id` check.
For `mode: solution` the sandbox requirement is replaced by its opposite. Content that is not customer-specific
is still promoted into `modules/` under ADR-020 and ADR-005.

Before the first production apply, a dry run prints the configuration the pack would add, and a second reviewer approves the pack (owner decision, Q-2). A pack that should not act yet ships its rules switched off.

The lint refuses an outbound action (a webhook or a connector call) in a solution pack unless `pack.json` declares it, and the dry run lists every declared one. The SSRF guard blocks internal addresses, not an endpoint written into the pack, so an undeclared outbound action could send a real tenant's records to a third party.

### Consequences

- This widens the trust model from sandboxes to real tenants. The platform-admin boundary and the lint are the
  controls, so Decisions 4 and 5 need the owner's explicit acceptance before anything is built.
- A content fix needs a new version. A wrong pack is corrected forward, by a new version, not edited in place.
- Because automations are live, a pack's automation or schedule rule starts working on the first matching event
  or fire. A pack that should not act yet has to ship its rules switched off.
- Work and tests: a migration for `tenant_pack_versions` and its isolation test; `apps/worker/src/demo-pack/`
  (`apply.ts`, `apply-config.ts`, the validator, the loader) and `apps/api/src/routes/platform-admin/demo-packs.ts`
  or a new route or CLI. Tests: a solution pack refuses a sandbox; a demo pack still refuses a real tenant;
  re-apply is a no-op; an upgrade updates an unchanged row and refuses an edited one; no records are written; the lint rejects a dangerous file and an undeclared outbound action; the audit entry exists in both logs.

### Open questions

**Q-1: is `mode` the right switch, or should solution packs be a separate loader?** Status: answered (owner, 2026-12-23). One loader with a mode, as Decision 1 says, so the lint and the guard cannot drift apart.

**Q-2: is the lint, together with code review in a private repository, enough for a production tenant?** Status: answered (owner, 2026-12-23). No. Add a dry run and a second reviewer before the first production apply, as Decision 5 now says.

**Q-3: what may a later version of a pack do to rows an earlier version created, and how is a bad pack backed out?** Status: answered (owner, 2026-12-23). A later version may update a row by its stable key when the row is unchanged since apply and refuses otherwise; a bad pack is backed out by a new version that switches its rules off, as Decision 3 says.

---

## Amendment 3 (2026-12-27): moving a solution pack's configuration to a new owner

**Status:** Accepted (2026-12-27, abmish, as this ADR's accepter ([Who accepts](README.md#who-accepts));
[comment on #1711](https://github.com/TinyPhi/OpenWind/pull/1711#issuecomment-8122942045)). It records abmish's decision of 2026-12-27 on
[#1540](https://github.com/TinyPhi/OpenWind/issues/1540#issuecomment-8117954044). The commands it describes were built
in #1696.

**Amends:** Amendment 2, Decision 4, which names an owner at apply time and says nothing about what happens when that
person leaves.

### Context

A solution pack's rows are owned by the tenant admin named at apply time. ADR-017 Decision 5 needs a schedule rule's
`created_by` to stay active in the tenant, so when that admin is deactivated, locked, erased or loses the admin role,
the rule stops creating tickets.

### Decision 1 — Ownership moves only by an explicit platform command

`demo:reassign-owner <pack-id> --tenant <uuid> --to <userId> --actor <sub or email>`, with `--dry-run`, run by platform
staff. `demo:stale-owners` lists what needs it and changes nothing. Deactivation and erasure move nothing by
themselves, and neither does a later `demo:apply --owner`: choosing a new owner is an authority decision.

### Decision 2 — Only pack-managed schedule rules move, for now

The command moves `created_by`, and a `template.assignedTo` that names the old owner or a person who can no longer be
assigned. It includes rules the tenant has edited, because ownership is not content; the stored content hash is
updated only for unedited rules, so an edited rule stays flagged for later pack versions. Teams, services, on-call
schedules and automation rules are not moved. Rows outside the pack are never touched.

### Decision 3 — A named, active tenant admin, or nothing

The new owner must be a member of the tenant, an active account and hold the admin role. With no owner named the
command refuses; it never picks another admin. It refuses a sandbox. Each reassignment writes
`pack.owner_reassigned` to the tenant's `admin_audit_log` and to the platform audit log.

### Decision 4 — `tenant_pack_versions.applied_by` stays as history

A reassignment does not change it. It holds a user id, so per-user erasure redacts it (built in #1714). Ids of people
erased before that are #1715.

### Consequences

- Nothing is moved until someone runs the command, so a tenant whose owner left has rules that fail until then.
- Pack rules are found by name. A rule the tenant has renamed is not listed or moved.
- Ownership of other kinds of pack row is decided when one is found to depend on an active owner.
- Erasing a person still leaves their user id in a rule's `template.assignedTo`. That gap is #1713.
