# Unresolved review items on merged PRs (unverified)

The full list behind [engineering-debt-screen-2026-12-09.md](engineering-debt-screen-2026-12-09.md). Every non-blocking item (`G` good to fix, `S` suggestion, `N` nit) found in the structured reviews and replies on the 500 PRs merged from 2026-08-04 to 2026-12-09 that no later review or reply marked fixed, resolved, closed or tracked in an issue.

**Read this as a to-verify list, not a to-do list.** An item can be fixed in a later commit without anyone writing that down, and the screen only reads review text. The shortlist in the main document is the part checked against `main`. Items already verified as fixed or decided are left out here. Text is shortened to 150 characters; the PR holds the rest.

## other (74)

- #1304 G1: (Moderate): an unmarked (pre-#799) account can still be adopted across organisations, along with its saved work.
- #1304 G2: (Low): a login with no usable subject skips the new checks.
- #1304 G2: (Low): a login with no usable subject skips the new checks.
- #1304 S1: –S4: unchanged.
- #1304 S4: The unverified-email line is logged at INFO on every sign-in of every unverified user. That's fine at today's volume, but DEBUG, or a once-per-account
- #1297 G2: The id is interpolated into the URL unencoded: ${API_URL}/entities/${id} . The value comes from a stored field. If an entity_ref value is eve
- #1296 S2: Global installs aren't the only way to drift. RUN npx <tool> or corepack prepare pnpm@latest would fetch an unpinned version too. Consider refusin
- #1294 G1 [Low]: A column key constructor reads Object.prototype. Impact: Low.
- #1294 G2 [Low]: parseDecimal refuses a small JSON number. String(0.0000001) is "1e-7", which fails DECIMAL_TEXT, so a value stored or posted as a number below
- #1294 S1: Computed cells (and totals) go out as JSON numbers through toNumber, which is exact only up to about 15 significant digits. Inputs allow 18 digits a
- #1289 S1: actorType is hard-coded to "user". This follows the existing pattern, but an edit made with an API key is recorded as a user. Deriving it from the
- #1286 S1: A key created with a lifetime under 14 days gets a "your key expires soon" e-mail on the next tick, minutes after its creator chose that expiry. Consi
- #1284 G2 [Low]: Every admin dashboard visit fetches the full key list. _Impact: Low._
- #1284 S1: The banner can't be dismissed, so an admin who has already planned a rotation sees it on every dashboard visit for 14 days. Consider dismiss-for-a-day
- #1284 S2: There are two thresholds: the keys-list amber badge uses 30 days and the banner 14 (noted in the PR). Pick one, or explain the difference in the UI, s
- #1283 S1: Rows still running past the window (from a crashed worker) are deleted too. That's harmless, but it also drops the evidence of a stuck run. Consider
- #1282 S5: The real-module block seeds through ModuleService.installModule, which reads the seed SQL from disk. Keep an eye on run time if more modules get the
- #1280 S3: Check that the admin UI shows the 422 message when the toggle fails, rather than a generic toast.
- #1274 G1 [Low]: The new ESLint block _replaces_ the packages-wide no-restricted-imports config for packages/org-directory files. _Impact: Low (defence in depth)._
- #1271 G1 [Low]: The "with a value" branch is untested. _Impact: Low._
- #1271 S1: The API still accepts fieldType: "formula" on field creation. That's correctly out of scope here (decision 5 is UI-only, #1259), but a partner or sc
- #1243 G1 [Low]: The #1227 (#1239) entry should be "Changed", not "Fixed". _Impact: Low._ The next-fires response's local field changed format, from a UTC …Z strin
- #1243 S1: #1219 is still open. If it doesn't merge, its entry has to come out of here, as your description says. Merging #1219 first removes that dependency.
- #1242 G1 [Moderate]: Nothing enforces the requirement. _Impact: Moderate (a written policy with no guard)._
- #1241 G1 [Moderate]: Using the live check's time widens which requests the close covers. _Impact: Moderate (it makes the narrow close somewhat wider)._
- #1239 G1 [Low]: The local field's format changed, which changes the API contract. _Impact: Low._
- #1238 G1 [Low]: The new exports map closes every other subpath of @platform/scheduler. _Impact: Low today, but a trap later._
- #1238 S3: As you noted, the tracker's #1208 and 3F rows still say the move is open. Make sure the post-#1235 edit happens.
- #1235 G1 [Low]: The PR description contradicts the diff. _Impact: Low (misleading record)._ It says "49 open, 49 listed (nine rows added)" and "#641 and #1212 are don
- #1235 S2: #1238 and #1240 both wait on this PR to update the #1208, 3F and sandbox rows. Merge this first, then have those two rebase and update their rows, so
- #1235 S3: For criteria 7 and 8, mention #1241 (live Stage 2 confirmation before the confirmed-off close) once it merges. It strengthens criterion 7's evidence t
- #1234 S3: The three options in your description (drop both, keep both, drop the other) are a decision for the owner. With these numbers I'd keep it as you've do
- #1223 S3: Noted. Nothing to change.
- #1221 S3: Not filed. I'll leave it for you to decide.
- #1218 G3: Not in this PR, to avoid colliding with #1214 on the tracker row (it rewrites the same #728 row). Filed as #1233, to be done after both merge, with #1
- #1218 G4: Filed as #1231.
- #1218 S3: Filed as #1232.
- #1215 S1: apps/api/package.json now requires ^8.23.0. That's harmless, but Dependabot raising the floor on every minor version means the ^ range never tra
- #1211 S1: Merge order. #1214 also rewrites the Open Tickets table (a Prettier reflow of the whole table), and it conflicts with this PR. Merge this one first; #
- #1210 S1: Process. The merge commit edc29098 was created outside the commit gate. Its content is #1209's gated commit, so there's no risk here. Next time, che
- #1210 S3: Twelve moderate and low advisories remain. Consider recording them in the overrides' "Deferred" block so the next audit can tell which ones were revie
- #1206 S1: The first bullet of the PR body still says "(Status: Proposed)" and "for review and acceptance", which contradicts the paragraph below it. It's a cosm
- #1206 S2: The next-fires preview follow-up named under A2 has no issue number. File one and link it, the way #1205 is linked for the dashboard, so the follow-up
- #1184 S5: The week log has three inaccuracies:
- #1154 G1: (non-blocker, low severity) — guard does not check role memberships or inherited privileges
- #1152 G1: · Good to fix · Non-blocker · Low — Comment in resolveSupersetErasureMode contradicts the actual "off" override behaviour
- #1152 G2: · Good to fix · Non-blocker · Medium — async observable-gauge callback may not be awaited by the OTel periodic exporter
- #1114 G1: (non-blocker) — handleSubmit makes two sequential HTTP calls when the repeat checkbox changes; they are not atomic
- #1114 G2: (non-blocker) — effectiveEndsAt uses fixed DAY_MS arithmetic, ignoring DST
- #1114 S2: , S4 Left for a follow-up; both are low risk today.
- #1111 S1: (suggestion) — CIRCLE_COLORS and ICON_COLORS are hardcoded HSL values
- #680 G1: (annual_spend_estimate type → currency): FIXED ✓
- #680 G3: filed as #682. The fix is a Zitadel grant update (search + PUT with the union of roleKeys), which should be verified against a live Zitadel.
- #672 G3: -new (repeated block): each pair sits in two separate branches (fields changed vs not), so each path runs the check once. I didn't restructure update
- #672 S1: (message): create now says "dueDate must not be in the past"; update keeps "must be after the entity's created date".
- #670 G1: (randomUUID() as resourceId for denied rows) — FIXED ✅
- #670 G2: (DEV_SUPERSET_DEFAULTS exported from production env module) — FIXED ✅
- #668 G2: (pip hashes): agreed. I'll do it as a separate change, since --require-hashes needs hashes for every transitive wheel.
- #668 G3: (seed SQL): the four interpolated UPDATEs now use bound parameters.
- #668 S1: (reporting on by default): that's the spec's decision (R16, amended 2026-09-11). The "Local setup" section in the standalone spec covers turning it of
- #667 G1: — Info tooltip not keyboard-accessible
- #665 S1: (reporting.exported with no caller): it does have one. Superset (standalone, Stage 2) writes it through record_reporting_audit() on every export.
- #664 G1: (first-login scope): documented in a comment at the rule. The fix protects a name that's already stored. On a first-ever sign-in with no name claim, t
- #595 G1: /G2 : left as follow-ups per your own suggestion, not blockers.
- #590 G1: (missing single-resource GET endpoints): ✅ RESOLVED
- #590 G4: : Noted, no action needed here.
- #586 G2: — template JSONB structural CHECK: ✅
- #584 G2: "involved" predicate — resolved by narrowing R3 to assigned-or-created (dropped "granted" — it lives in a JSONB column reporting can't read; stated as
- #583 G4: — apps/api/vitest.config.ts's resolve.alias now includes @platform/teams.
- #583 G4: — apps/api/vitest.config.ts's resolve.alias now includes @platform/teams.
- #558 S1: — OTel span names semconv → **FIXED**
- #556 S1: — NOT APPLICABLE TO THIS PR
- #556 S2: — RESOLVED
- #556 S3: — NOT APPLICABLE AS STATED

## security/privacy/tenancy (64)

- #1308 S2: Record the known limit, so "resolved" isn't read as complete. The e-mail goes to the key's **creator** only. #1286 G1 (still open) noted the creator m
- #1299 G1: Spec R1 overstates the config-SQL lint. The line "is rejected, so a pack cannot step outside the tenant's row-level security" isn't true of the implem
- #1298 S3: wipeTenant reads tenants.config without a tenant context. That's fine for a platform CLI, but say so in a comment, since CLAUDE.md asks for explic
- #1297 G1 [Moderate]: The reference-title cache is module-level and keyed by id alone, so it outlives a sign-out. Impact: Moderate (privacy, shared devices).
- #1292 G1 [Moderate]: The lock query has no tenant filter, and for a global type the lock may not happen at all. Impact: Moderate.
- #1292 S2: The 409 body includes current. That's fine for the type's owner, but on a global type it reveals nothing beyond the caller's own view, because the c
- #1291 S1: (privacy, owner's call). workflow_events.comment is free text that users type, and it is in the granted column list. It can hold personal data, and
- #1288 G1 [Moderate]: A global field (an entity type with a null tenant) is checked only against the caller's tenant's rules. Impact: Moderate. Deleting a field on a global
- #1286 G1 [Moderate]: The recipient is the key's creator, with no check that they are still a member of the tenant (or an admin). \*Impact: Moderate (privacy and effectivene
- #1286 S3: The first tick runs at worker start. During a rolling deploy across replicas, every instance ticks at once. The claim makes that safe, but it means N
- #1284 G1 [Moderate]: The banner only sees the first 100 keys, newest first, so it can miss exactly the keys that expire first. \*Impact: Moderate for tenants with many keys
- #1284 S3: The colours are hard-coded inline (hsla(35,90%,50%,…)). Use the design-system warning tokens from @platform/ui (TOKENS) so dark mode and theming
- #1283 G2 [Low]: The first sweep on a large tenant does a full scan per batch. _Impact: Low to moderate (first run only)._
- #1283 S2: User erasure (user-erasure.ts) doesn't scrub trigger_event copies for an erased user within the window. Retention now bounds that exposure to 90 d
- #1282 G2: ModuleService.uninstallModule is called directly , so the route-level guarantee (admin only, tenant from auth) is covered by the unit test only. Tha
- #1281 S1: migrate interpolates REPORTING_BINDING_SECRET from .env but has no env_file: .env.local, unlike bootstrap. If an installation keeps that sec
- #1274 S2: The teardown sweep deletes from every tenant_id table and swallows errors with .catch(() => undefined). If an append-only table (such as the audit
- #1273 S1: The WITH CHECK test asserts only .rejects.toThrow(). Any error passes: a foreign-key violation, a trigger, or a cross-tenant reference check.
- #1273 S2: The scope list has no entry for teams, org-directory, scheduler, telemetry, secrets or redis. The doc reflects the config accurately, but
- #1272 G2 [Moderate]: The board now loads up to 10× more data per view (500 vs. 50 records, with full fields). _Impact: Moderate on large tenants._
- #1242 S1: The section names the API as well as the worker. The API also calls Superset (guest tokens, ADR-019), so the same rule covers that path. One clause sa
- #1241 G2: The probe runs every sweep (every 5 minutes) while the stored check says off. That is one login, one status call and one smoke erase each time, agains
- #1241 S2: Add the probe outcome to the sweep's summary or a metric (for example superset_erasure_confirm_off_total{result}). A stored "off" that Superset keep
- #1240 S3: As you note, a tenant password policy stricter than the default isn't covered. The generated password is 18 characters, so a minimum length up to 18 p
- #1234 S1: The fourth test ("still answers a filter on the breached action") only shows that count(\*) returns 0, which would pass with or without any index.
- #1223 S3: Noted. Nothing to change.
- #1218 S1: One supersetErasureTotal.add(closed, ...) replaces the loop. The unit test asserts the single call.
- #1218 S2: The runbook says how to tell user and tenant not_owed rows apart (metadata.kind, metadata.requestId) and that a large backlog closes over severa
- #1218 S2: The runbook says how to tell user and tenant not_owed rows apart (metadata.kind, metadata.requestId) and that a large backlog closes over severa
- #1218 S4: Deferred. It is a good test (the confirmedOff rule needs ok, verified and stage2 === false together) and I'll add it as a follow-up.
- #1216 G2: (docker/observability/alert.rules.yml, docs/runbooks/breach-notification.md) : Changed SecurityAuthFailuresHigh from a fixed >= 20 count to a
- #1204 S1: tenantCounts serialises every tenant with open erasures into one JSON value. It's bounded by tenants, so that's fine, but note the bound next to SU
- #1198 S1: includeDeleted also keeps every purged tenant forever. That was already true, since ne(status, 'deleted') included purged, but it grows by one
- #1187 S3: (N+1 on timezone lookups): The LIST endpoint loads tenantSettings once in the same Promise.all as the member-batch and holder-batch queries (on-c
- #1187 S3: (N+1 on timezone lookups): The LIST endpoint loads tenantSettings once in the same Promise.all as the member-batch and holder-batch queries (on-c
- #1187 S4: (rotationStatus silently ignored if rotation row vanished): Now returns { status: "not_found" } with the test asserting no writes were made (on-c
- #1184 S2: pseudonymiseReportingAuditActor returns a count that eraseUserFromTenant discards (user-erasure.ts, call site). Surface it in UserErasureResult
- #1182 S2: Soften the privacy claim. subject_hash is auditResourceId(zitadelId): a UUIDv5 under a namespace constant hard-coded in packages/audit/src/resour
- #1182 S3: Bound label cardinality. One series per pending erasure (up to 500 per tenant × tenants) is unbounded during a Superset outage combined with a bulk of
- #1155 S1: (suggestion) — criterion 9 references SUPERSET_DEPLOYMENT while the current main branch uses SUPERSET_ERASURE_ENABLED
- #1152 G1: · Good to fix · Non-blocker · Low — Comment in resolveSupersetErasureMode contradicts the actual "off" override behaviour
- #1152 G2: · Good to fix · Non-blocker · Medium — async observable-gauge callback may not be awaited by the OTel periodic exporter
- #1152 G3: · Good to fix · Non-blocker · Low — Multiple worker replicas each increment supersetErasureSelfcheckTotal independently
- #1152 S1: (suggestion) — No log when scheduleSupersetErasureSelfcheck removes an old repeatable
- #1111 G1: (non-blocker, accepted product decision) — DEFAULT_TIMEZONE is hardcoded, no per-tenant awareness
- #686 S1: the jsonb_typeof CASE with the #- array note isn't in this PR. It's in #681's user-erasure.ts (the \_\_accessUsers legacy-shape fix), which alre
- #681 N2: checked retrospectively. saved_views is the only RLS policy anywhere that reads app.user_id, and it compares as text (user_id = current_setting('
- #670 S1: (per-user mint rate limit): agreed as a follow-up before live load.
- #666 G1: — Non-secret string fields accept empty string
- #665 S1: (reporting.exported with no caller): it does have one. Superset (standalone, Stage 2) writes it through record_reporting_audit() on every export.
- #663 G1: (index for the own-rows EXISTS): already covered. workflow_events has indexes on (tenant_id, instance_id) and (instance_id, idempotency_key), an
- #663 S1: (workflow_events.comment free text): agreed. I'll make sure it's recorded in the privacy impact assessment before Stage 2 (SQL Lab) goes live. Stage
- #663 S1: (workflow_events.comment free text): agreed. I'll make sure it's recorded in the privacy impact assessment before Stage 2 (SQL Lab) goes live. Stage
- #659 S5: — 422 message is ambiguous: "No ticket entity type found for this tenant" fires even when the real root cause is workflowId not found + no ticket
- #599 G1: → §B B11. The unauthenticated-API finding with its date, the three endpoints and the AUTH*ROLE_PUBLIC coupling — recorded as \_why* R6 and R16 compou
- #590 G2: : /current's user lookup now filters by inArray(tenantUsers.userId, [...allUserIds]) instead of scanning the whole tenant.
- #586 G1: — entity_type_id tenant provisioning gap documented: ✅ Migration comment points to tracking issue #593 for Phase 2 route validation.
- #586 S1: (single FOR ALL RLS policy convention): left as-is per the existing migration comment's reasoning — worth a db-conventions.md note but not a merge
- #585 S1: : Added a comment on migration 0097 documenting that ticket_labels' tenant_id isn't derived from the PK — the app-layer insert path is responsible
- #584 G3: service account permission — named exactly: can_grant_guest_token.
- #584 G4: GDPR/cache erasure — added to Stage 1 (was only in Stage 2); Superset's Redis TTL will be set to the deletion SLA.
- #574 S1: — the cross-tenant isolation test now seeds a real second tenant instead of an unregistered UUID, matching resolve-origin-display.isolation.test.ts'
- #574 S1: — the cross-tenant isolation test now seeds a real second tenant instead of an unregistered UUID, matching resolve-origin-display.isolation.test.ts'
- #555 S2: — SUGGESTION / LOW: packages/db/migrations/0001_rls_and_tenancy.sql:82 — uses a ⚠ emoji in the SQL warning comment. code-style.md says "only use

## docs/comments/wording (47)

- #1308 S1: "Every successful API-key response carries X-API-Key-Expires-At" is slightly too broad. A key with no expiry gets no header, by design. Suggest "eve
- #1305 S1 [Low]: The 99th percentile could hide a rare hang. Impact: Low. Spec R19 is "never run long". With a 99th-percentile check, up to 100 of 10,000 strings can t
- #1299 G2: Merge order with #1290. Its allowlist holds docs/specs/demo-packs.md and docs/specs/line-items-field.md. When this PR creates them, the ADR-refere
- #1299 S3: The line-items spec could note that computed values travel as JSON numbers today and lose precision past about 15 significant digits (see #1294 S1), o
- #1297 S1: Number(cv.amount) turns a non-numeric amount into NaN, which renders "₹NaN". Check Number.isFinite and fall back to the plain form. Also, Intl
- #1296 S3: As you note, node:22-alpine still floats. Pinning it by digest (with Renovate or Dependabot to bump it) is worth an issue under ADR-023, since the b
- #1296 S4: After merge, update ADR-023's OQ-8 row ("Deferred — tracked in #1279"), whichever of this PR and #1287 merges second.
- #1295 S1: If any browser client calls with an API key, it can't read the header without Access-Control-Expose-Headers: X-API-Key-Expires-At. Partners are serv
- #1294 S2: Merge order with #1290: its allowlist holds packages/line-items, which this PR creates. Whichever merges second must drop that entry, or the ADR-ref
- #1287 S2: The ADR-004 CF-02 row cites #1282, which is merged ✅. That's fine.
- #1286 S4: Record the answer to ADR-012 OQ-1 (a human edit), as the PR notes.
- #1283 S3: Record the MT-05 closure in ADR-001 (a human edit), as the PR notes.
- #1282 S2: dataRetained: true is a constant. If a later "uninstall and purge" mode is ever added, the field gains meaning; until then, document it in the API r
- #1282 S3: Record the CF-02 answer in ADR-004, as the PR notes. That's a human edit to follow.
- #1281 S3: About the process note (.env deleted, then restored from git): thanks for disclosing it. Consider a guard-hook rule against deleting tracked dotfile
- #1280 S1: The check is structural only: a path guarded by conditions that can never be true (for example, actor rules no role can satisfy) still passes. That's
- #1274 G2: The description says a relative-path probe was "refused by both ESLint and dependency-cruiser". The new ESLint group matches only @platform/\* specif
- #1272 S2: order is documented only in the route comment. If GET /entities appears in any API reference, add it there.
- #1270 S1: The ADR-022 header now accepts the base text and Amendment 1 in one sentence, with "(decisions recorded on PR #1245)" twice. A second sentence citing
- #1270 S2: ADR-009's own text still describes script actions. Item 5 in ADR-004 is the right place for the decision, but a one-line forward pointer in ADR-009
- #1244 S2: The first access-logs column header is an empty label (a status dot). Give it a visually hidden accessible name (t("accessLogs.colOutcome")), since
- #1244 S3: No CHANGELOG entry is the right call while only en is enabled. Mention #1236 in the entry for whichever PR enables the second locale.
- #1243 S2: For the next round of parallel PRs, ask each one to add its changelog entry under a per-PR heading, at the bottom of the Unreleased block or in a cha
- #1240 S1: The T5 table cell is now a full paragraph, and it re-padded the whole Phase 1 table (most of this diff is whitespace). Keep the cell to one line ("don
- #1239 S3: Your "left alone" note says the execution history and rules list still use the browser's zone with no label. Consistent per-rule zones are worth a sma
- #1234 S2: beforeAll runs ANALYZE admin_audit_log on the shared isolation database. It's harmless, but it updates statistics that other suites running in par
- #1230 S3: The README edit also adds the missing ADR-024 link, which is good. The new count line ("ADR-018 and ADR-020 through ADR-025 are Proposed") should be c
- #1202 S1: minimumFireGapMs runs up to 200 next() calls on every POST and PATCH. That's fine, but add a comment noting it's bounded, so nobody later raises
- #1197 S1: Header history is now nesting in the header. Line 3 chains two "Before that, …" clauses. The convention #1193 followed was to move the previous header
- #1197 S2: Merge order to avoid staleness. With #1196 open and also editing the #1081 row ("implemented"), whichever of the two merges second will conflict on th
- #1191 G1: — Comment omits sessionStorage
- #1165 S2: (Changelog conflict) : Resolved merge conflict in \CHANGELOG.md\ with latest \main\.
- #1156 G1: Stale future-tense references in week-log
- #1156 S1: Placeholder consistency in week-log
- #1115 G3: Week-log now says #1115.
- #1115 S1: Comment re-wrapped.
- #1115 S1: Comment re-wrapped.
- #1115 S2: The two adjacent [Unreleased …] CHANGELOG sections were already that way on main; I left the convention for the project to decide.
- #1114 S3: Comment on the notices foreign key that a window's notices are deleted before the window.
- #667 S1: (isPlainUser asymmetry): the customer nav's Reporting link now has a comment saying it's deliberately not behind !isPlainUser.
- #667 S1: (isPlainUser asymmetry): the customer nav's Reporting link now has a comment saying it's deliberately not behind !isPlainUser.
- #664 G1: (first-login scope): documented in a comment at the rule. The fix protects a name that's already stored. On a first-ever sign-in with no name claim, t
- #663 S2: (docker/superset/ absent here): it's in #668. Until then the DB side fails closed: no stamp means 0 rows, as the isolation suite shows.
- #585 G2: (severity/priority semantic distinction): confirm if addressed in ADR-016 or deferred.
- #575 S2: Added inline comment above getMissedFires() in §3.5 specifying the algorithm: cron-parser parseExpression iterator starting after originalSchedul
- #555 S1: — SUGGESTION / LOW: login.tsx:17-22 — the comment reads "RFC 4122 UUID v4 shape" but the regex /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0
- #521 N1: — SUGGESTION · Doc wording

## deploy/migration/ops (37)

- #1304 S2: Live sign-in check before Stage 2 is turned on. The tests stub the parent login, and the subject lookup depends on Flask-AppBuilder internals: the Ro
- #1299 S2: The line-items spec says a get of one 200-row record computes in ≤20 ms "on the CI runner, asserted at 5× headroom". Timing assertions on shared runne
- #1296 S1: check-bootstrap-image.ts is a non-test source file in packages/openbao-deploy/src, so it is compiled and type-checked as package code. It reads mo
- #1290 G2: It isn't wired into CI. .github/workflows/ is human-only, so until a maintainer adds pnpm check-adr-references to a workflow, this only runs when
- #1289 S2: Edits to an existing transition (its label or required fields) and workflow-level settings are not audited. This is documented as out of scope. Please
- #1288 S1: Scan-then-delete is not atomic: a rule created between the scan and the delete escapes the check. This is documented in the code. A FOR UPDATE on th
- #1285 S1: The Runtime images and Docker build CI jobs are skipped on this PR. The lockfile change affects the images, so it's worth one manual image build,
- #1281 G1 [Moderate]: Two migration runners can race on a fresh setup. _Impact: Moderate (dev and onboarding reliability)._
- #1281 G2: The real production check wasn't run. The PR itself says so. pnpm --filter @platform/openbao-deploy check:prod-compose (and --rollback) must run w
- #1281 S2: Every docker compose up -d now re-runs the catalog sync. That's idempotent and fine; just note it in local-setup.md so a slow up is not a surpri
- #1280 S2: Since new workflows start active, the main way to create an unfinishable workflow (create it, then delete the final step) isn't covered. The owner acc
- #1242 S2: Check whether the dev docker-compose.yml publishes Superset's 8088 port to the host. If it does, add a note that this is dev-only, so the compose fi
- #1241 S1: The live answer is as trustworthy as the worker-to-Superset link. #1242 documents the private-network or https requirement, so merge it together with
- #1223 G1: Acknowledged: whichever of this and #1221 merges second needs a rebase on the runbook, CHANGELOG and tracker row. I'll do that after the first one lan
- #1223 S2: The runbook now says the limit is per worker process, so each replica warns once for the same rule.
- #1223 S2: The runbook now says the limit is per worker process, so each replica warns once for the same rule.
- #1218 G1: , not changed as suggested. NOT VALID followed by VALIDATE CONSTRAINT would not shorten the lock here. This repo's migrator (drizzle-orm/postgres
- #1218 G1: , not changed as suggested. NOT VALID followed by VALIDATE CONSTRAINT would not shorten the lock here. This repo's migrator (drizzle-orm/postgres
- #1210 S2: cross-spawn 7.1 changes how arguments are escaped on Windows, which is the actual fix. Lint runs on Linux in CI, so it isn't exercised there. A quic
- #1209 S3: As you say under "Not done", a guard would catch this kind of failure early, for example one advisory CI run with TZ and a faked clock set a year ah
- #1206 S3: The docs/runbooks/schedule-min-interval.md link only resolves once #1202 merges. That's one more reason for the merge order.
- #1198 S2: Rollout note. "Dashboards or alerts outside this repo need the new name" belongs in the CHANGELOG entry's upgrade notes as well as the PR body, so ope
- #1191 S2: — NODE_MAJOR >= 25 path is never exercised in CI
- #1184 S4: Rows written before this PR still hold raw SQL until the 90-day sweep. There are no Stage 2 deployments, so this is low risk, but say so in the week l
- #1165 G1: (Stale migration reference in comment) : In [apps/api/src/routes/platform-admin/sandboxes-list.ts](file:///d:/myrepo/OpenWind/apps/api/src/routes/plat
- #680 G2: (runbook note for delete-then-reinsert in 002_workflow.sql): FIXED ✓
- #680 S2: no change needed. The engine defaults triggeredBy to "user" (packages/workflow-engine/src/engine.ts:202), and the transition route passes "user
- #672 G2: -new (configurable window): left fixed for now. A documented constant is easier to reason about in SLA reports than a per-deployment value; happy to a
- #668 S1: (reporting on by default): that's the spec's decision (R16, amended 2026-09-11). The "Local setup" section in the standalone spec covers turning it of
- #668 S1: (reporting on by default): that's the spec's decision (R16, amended 2026-09-11). The "Local setup" section in the standalone spec covers turning it of
- #663 G2: (own rows on workflow_events): added. The fixture now has one event per ticket; a non-staff session sees only the event on its own ticket, and a sta
- #659 S4: — resolveEntityTypeId PATCH null fallback needs a comment: When workflowId lookup returns null, the code silently falls back to the existing enti
- #659 S7: — Isolation test cleanup missing entity types: afterAll in both new isolation suites does not delete entityTypes rows created in beforeAll. Othe
- #590 G3: : Still deferred to CI per the standing Windows-limitation note (isolation/integration coverage for /current's edge cases) — will pick up if you'd l
- #586 S2: — rule_id FK RESTRICT comment: ✅ Comment in migration 0102 explains why RESTRICT is appropriate (schedule_rules are soft-deleted only).
- #542 N4: — login.tsx does not UUID-validate workflowId/entityTypeId before embedding them in OAuth state (non-blocker)
- #541 S1: — SUGGESTION / LOW: The /ws/ nginx block is missing proxy_set_header X-Forwarded-Proto $scheme;, while the /api/v1/ block includes it. Neither t

## tests/coverage (30)

- #1305 S2: The week-log mentions only the #1295 failure. #1306 hit the same timeout an hour later, which is worth one line, because it shows the flake was not a
- #1298 S1: The known gap "worker-vs-API contract test (T27)" means pack inserts for teams and schedule rules can drift from the API's validation. A shared valida
- #1291 G1 [Moderate]: Four ways a privilege can reach analytics_user without the test noticing. Impact: Moderate (the guard exists to catch exactly these).
- #1288 S3: formulaMentions also accepts a bare name. Embedded names are handled (tested), but a bare name inside a string literal ("amount") or a member of s
- #1285 G1 [Low]: The pin forces exceljs onto a minor it doesn't declare (^0.10.11 → 0.12.x). _Impact: Low._ The export tests read workbooks back through exceljs, whi
- #1282 S4: The reinstall test asserts counts and the enabled flag. It doesn't prove a reinstall keeps the _same_ rows (same ids) rather than deleting and re-crea
- #1274 S1: The tests depend on running in order (test 5 re-erases EMPLOYEE, erased in test 1; test 3 depends on tests 1–2). That's fine under vitest's in-file
- #1272 S3: The isolation test sets createdAt with a superuser db.update. That's fine for a fixture, but a comment noting it bypasses the engine would help th
- #1271 S2: The ten non-English locale files carry the English string, per convention. That's fine, but it adds one more untranslated key to the backlog that the
- #1240 S2: The code: 6 and message branches of isConflictResponse remain unexercised. A unit test with the exact 409 bodies you captured ("Organisation's nam
- #1239 S2: isoInTimeZone relies on full ICU data in the Node runtime, for longOffset and fractionalSecondDigits. Official Node images ship full ICU, but a
- #1238 S1: The import-chain test parses import … from "…" with a regex. A dynamic import() or an export … from re-export would slip past it. That's fine fo
- #1223 G2: At the cap the oldest key is dropped, not the whole set, so a full fleet no longer re-warns for every thinned rule at once. The logic is in a small f
- #1218 S4: Deferred. It is a good test (the confirmedOff rule needs ok, verified and stage2 === false together) and I'll add it as a follow-up.
- #1209 S2: The same FAR_FUTURE block is copied into three files. Consider a shared test-utils helper.
- #1199 S2: afterAll deletes from append-only admin_audit_log. That works only because the test connection is privileged. A short comment saying so would stop
- #1191 S1: — vi.stubGlobal workaround in login.test.tsx is now redundant
- #1187 S4: (rotationStatus silently ignored if rotation row vanished): Now returns { status: "not_found" } with the test asserting no writes were made (on-c
- #1184 S3: ensure_superset_stub (test_audit_mapping.py:33-60) writes a fake superset/models/core.py whose only purpose is to satisfy the NullPool AST guard
- #680 N1: agreed. currency is only length-checked. That's fine while intake is seed and fixture only; it should become an ISO 4217 check when #634 turns this
- #680 N2: (advanceVendor rejected-path logic fixture-coupled): FIXED ✓
- #680 S1: fixed. New test covers rejection at legal_review and pending_final_approval: comment required, and a wrong-department reject returns TRANSITION_F
- #664 G2: — Unnecessary fetch stub in the email test
- #659 S3: — On-call success path idempotency not explicitly tested: The new resolve-oncall.isolation.test.ts idempotency test only exercises the no-schedule (
- #585 G1: (soft-deleted label name reuse test): ✅ RESOLVED
- #574 S2: — added multi_enum unit tests for the string[] options shape and the empty-options fallback.
- #574 S2: — added multi_enum unit tests for the string[] options shape and the empty-options fallback.
- #558 S3: — Test coverage spec for resolve_oncall edge cases → **FIXED**
- #397 N1: (GET /plugins missing requireRole): requireRole("admin") added. Happy-path test updated to require admin role; new 403 test added for non-admin call
- #397 N2: (GET /plugins no 500 test): returns a generic 500 for an unexpected error test added. ✅

## performance/queries (26)

- #1304 S1: –S4: unchanged.
- #1299 S1: N17 (the board shows only the oldest 50 records and never loads more) is a real-customer bug beyond demos, not just a pack constraint. It's in pendin
- #1297 S2: One request per distinct reference is fine for a detail page. If this component is reused in lists, batch the lookups.
- #1288 S2: notify action payloads (template variables such as {{fields.x}}) aren't scanned, so a deleted field renders empty in notifications. Either scan th
- #1285 S2: Track upstream: an issue to drop the override when exceljs releases a patched unzipper (or when exceljs is replaced) would keep "revisit" from dependi
- #1272 S1: Column counts come from the loaded records. When truncated is true they are undercounts, and the notice says so. A per-state count endpoint, or cou
- #1244 G1 [Low]: The access-logs error fallback only translates half the cases. _Impact: Low._ err instanceof Error ? err.message : t("accessLogs.failedToLoad") show
- #1235 S1: The 3A–3H and effort tables were re-padded in full, so most of the +92/−69 is whitespace. That's unavoidable with Prettier's table formatting when one
- #1234 G1 [Moderate]: DROP INDEX can queue behind a long-running query and block writes while it waits. _Impact: Moderate on a busy production database._
- #1223 S1: clearThinnedWarningMemory is marked @internal, test-only.
- #1223 S1: clearThinnedWarningMemory is marked @internal, test-only.
- #1209 S1: Pin the clock instead of reading it. Each fixture reads Date.now() when the module loads, and the component reads it again when it renders. That wor
- #1204 S2: Logging callback failures at debug means they're invisible in production at the default info level. Consider warn, rate-limited to once a minute
- #1199 S1: Seq-scan comparison. The test disables seq scans for the plan check, which is fine, but it can't show the index beats the existing admin_audit_log_cr
- #1194 G4: batch-boundary case: exactly 1000 and 2000 SQL-bearing rows, to prove the < BATCH_SIZE exit doesn't leave a remainder or loop once more than needed.
- #1183 G1: /G2/S2/S3 — failed-job recovery points at the audit log (a "resolved" alert does not mean the person was erased), with a weekly query (run against a r
- #1114 S1: (suggestion) — presentRotation makes 2 queries per rotation in the list handler
- #686 S2: I'd keep the query as is. ruleInScope treats only null, "" and a missing key as "any". false and 0 are _set_ values that never equal a real
- #680 S3: noted as a known limitation in the README. The other two rejection paths are covered by the S1 tests.
- #670 S1: (per-user mint rate limit): agreed as a follow-up before live load.
- #670 S2: (LIKE escaping) and the CodeQL note on query.ts: resolved by the endpoint's removal.
- #668 G1: (memory): a 2GB limit on superset; it uses about 400MB at rest.
- #659 S2: — resolveTeamDisplayName performance: Called on every GET /entities/:id where fields.team_id is set with no caching at any layer. At scale this
- #659 S6: — UI test missing server-error coverage: schedule-rules/index.test.tsx has no test simulating a non-200 server response on submit. The old client-si
- #584 S1: –S4 — R6/R7 ordering fixed, threat re-categorized (Spoofing → EoP for the revoked-session case), R11 floor set at **200 concurrent dashboards** (with
- #558 S2: — Rate-limit annotation on notification routes → **PARTIALLY FIXED**

## error handling/edge cases (8)

- #1280 G1 [Low]: Check-then-update race. _Impact: Low._
- #1280 G2 [Low]: Map the code in the global error-handler.ts too. _Impact: Low._
- #1271 G2 [Low]: Two other places still show a plain dash for an empty formula. _Impact: Low (cosmetic, and existing formula fields are rare)._
- #1238 S2: The script needs pnpm --filter @platform/scheduler build first, because it reads dist. A missing build fails with a module-not-found error that do
- #1221 S3: Not filed. I'll leave it for you to decide.
- #672 S1: (message): create now says "dueDate must not be in the past"; update keeps "must be after the entity's created date".
- #590 S2: : Applied the {status, row} pattern to teams.ts's POST so an empty .returning() can't silently 201 with data: undefined.
- #583 S2: (meta.refId in 422 error responses): deferred to Phase 2 routes PR to decide at the API envelope level

## naming/consistency/duplication (6)

- #1304 S3: Picking between duplicates. When a subject has two accounts and neither matches the login name, the most recent sign-in wins. The _other_ account may
- #1283 G1 [Moderate]: Deleting success rows removes the automation dedupe guard. With the minimum override of 7 days, a replayed event can re-run side effects. \*Impact: M
- #1240 G1 [Moderate]: The duplicate-email finding affects more than sandbox provisioning. _Impact: Moderate (an assumption elsewhere may be wrong)._
- #1165 G2: (Redundant encodeURIComponent) : In [apps/admin-ui/src/hooks/use-login-org-branding.ts](file:///d:/myrepo/OpenWind/apps/admin-ui/src/hooks/use-login-o
- #668 S2: — :? message inconsistency on SUPERSET_SERVICE_ACCOUNT_PASSWORD
- #659 S1: — service_id naming inconsistency: TemplateSchema uses camelCase for assignedTo / teamId but keeps service_id (snake_case). Inconsistent in

## ui/i18n/a11y (9)

- #1292 S1: This touches .claude/, so it needs a code-owner review. This review counts as mine.
- #1288 S4: This touches .claude/, so it needs a code-owner review (you and me). This review counts as mine.
- #1286 G2 [Low]: The invariant "expires*at never changes after creation" isn't true. \_Impact: Low (the logic is still correct).*
- #1286 S2: The title and body are English only, like the other worker-generated notices. Track this alongside the i18n backlog.
- #1284 S4: The ten non-English locales carry English text, per convention.
- #1244 S1: Hindi, Bengali and the other Indic languages use the same one/other plural categories as English, but some locales you might add later (for example a
- #1239 S1: If a stored rule's timezone is somehow invalid, toLocaleString(..., { timeZone }) throws a RangeError and the detail page crashes. The API validat
- #1111 G2: (non-blocker, minor) — "Pause rule"/"Resume rule" labels are hardcoded English while edit/delete use t()
- #669 G1: — Inline style rather than design system class

Total listed: 301.
