## 2026-12-24 — Solution packs: follow-ups from the reviews of #1513, #1518 and #1519

**Session type:** Code
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1526-pack-review-followups`

The non-blocking points abmish raised when approving #1513, #1518 and #1519 (ADR-022 Amendment 2), plus the test
pin for #1526.

### Done

- **`apps/worker/src/demo-pack/apply.ts` (from #1513):** `assertOwnerIsTenantAdmin` now runs after the "already
  applied" return, so a no-op re-apply and its platform audit backfill no longer need Zitadel. A new version
  still fails closed. New unit test: a re-apply with Zitadel unreachable backfills the entry and never calls it,
  while v2 is refused; it fails on the old order.
- **`apps/worker/src/demo-pack/lint.ts` (from #1518):** the scanner skips `E'...'` strings, where `\'` is an
  escaped quote, and double-quoted identifiers (with `""` escapes). Two new cases, each failing on the old scanner.
- **`apps/worker/tests/isolation/solution-pack-lifecycle.isolation.test.ts` (from #1519):** step 4's comment names
  #1526, and an `it.todo` pins "exactly one platform entry". `purge()` no longer swallows errors.

### Changed from the plan

The plan said to pin #1526 with `it.fails`. The race is rare, so "exactly one" holds on most runs, and `it.fails`
would fail CI at random. `it.todo` is the deterministic pin the reviewer also offered.

### Verification

- Worker typecheck and eslint clean.
- `src/demo-pack`: 117 of 120 pass; the three failures are the Windows-only `loader.test.ts` cases that also fail
  on `main`.
- Pack isolation tests (lifecycle, tenant-pack-versions, demo-pack-apply): 44 pass, 1 todo; the lifecycle file
  passes twice in a row.

### Security review (#1527, and #1513's owner check)

No critical, high or medium findings: moving the owner check opens no write path, Zitadel failures still
refuse, and the scanner changes can only make the scanned body longer. Fixed from the low findings:

- **Lint, from the #1511 review:** pack config SQL may no longer call session-level advisory locks
  (`pg_advisory_lock*`, `pg_try_advisory_lock*`), which outlive the rollback on a pooled connection, or
  `pg_sleep*`. `pg_advisory_xact_lock` is still allowed.
- **Lint:** an identifier may hold any letter, so `üe'...'` is no longer misread as an `E'...'` string; and
  `'type', E'webhook'` (or `N'...'`) is caught like `'type', 'webhook'`.
- **Backfilled audit entry:** records `ownerUserId` and `backfilledBy` (who repaired it, not who first applied).

Not fixed here: `readUserRoles` does not check the Zitadel user's state, so a deactivated user who still
holds the `admin` grant passes the owner check (from #1513, low). The fix is in `packages/auth`.

### Review of #1527 (abmish)

The backfilled `pack.applied` entry named this run's `--owner`, which on the no-op path is only checked for
tenant membership, so it could name any member. It now names `tenant_pack_versions.applied_by`, the owner
stored when the version was applied. A real-Postgres test re-applies with a different non-admin `--owner`
while Zitadel is down and finds the stored owner in the entry; it fails on the previous commit.
