# 2026-12-01 — Superset erasure requests, part 1 (#1212)

The 90-day access-log retention sweep deletes every audit row older than 90 days, and the Superset erasure
monitoring read its open erasures from those rows. An erasure open past day 90 therefore left the monitoring,
and its evidence went with it. Decision (owner, 2026-12-01): option 3 in #1212, a table of its own that the audit
sweep never touches. Spec: `docs/specs/superset-erasure-requests.md`. This is part 1 (expand); part 2 switches the
sweep to the table.

## Done

- **Table** `superset_erasure_requests` (0170): RLS (`NULLIF` form), CHECKs (a completed row holds no `subject` or
  `subject_hash`; a tenant request holds none; a failed row has `failed_at`), a partial unique index
  (`NULLS NOT DISTINCT`, one owed request per person or tenant), `app_user` without DELETE, no grant to the retention role.
  No foreign key on `tenant_id`, like `admin_audit_log`.
- **Backfill** (0171): opens requests for the erasures the audit sweep sees as unfinished today (earliest unfinished
  episode per person, terminal `failed` and `breached` carried over), only where the deployment has used Superset. Idempotent.
- **Writers**: the user erase route opens a request in its transaction; the tenant purge opens one with `purge.completed`
  and again on a retry of an already-purged tenant. The "owed" rule is `supersetErasureOwed` (`@platform/redis`);
  the API resolves the mode once before the transaction and hands it to `eraseUserInSuperset`.
- **Closers**: the worker closes in the same transaction as `superset_erasure.completed`, using the time Superset finished
  (`erasedAt` on the job), and marks failed with `superset_erasure.failed`.
- Guards: table in `ERASURE_EXEMPT_TABLES`; purge fixture seeds a tenant-kind row.

- **Review fixes** (before the PR): a second erasure of the same person while the first job is still running is
  merged into the open request, so the request carries `renewed_at` and a job closes only what it covered; the tenant
  purge reads Superset's state once per run so the request and the queueing cannot disagree. The new isolation test
  for `renewed_at` also caught a real bug (an untyped `Date` parameter inside the close predicate), fixed with a cast.

- **Security review** (no blocking findings): the failure handler no longer creates a request (it could put a closed
  person's id back); `app_user` can update only the lifecycle columns, not `requested_at`, `tenant_id` or `kind`.
  Not changed, written in the spec: an erased person's id now stays until Superset finishes (part 2 must close
  confirmed-off requests and bound the rest); the backfill's hash check is not possible in SQL and its gate stays
  deployment-wide, because a per-tenant gate could suppress a real erasure.

## Decisions kept for the owner (spec "Open items")

- Closed rows are kept with counts and no identifier; no retention limit yet.
- No row is written when Superset owes nothing (off, or confirmed Stage 2 off).
- The backfill only runs where Superset has been used.
- `admin_audit_log` retention is unchanged; the closed request, not the `superset_erasure.*` audit rows, is the lasting completion record.

## Found while building

- `subject` does not match the per-user erasure guard's naming pattern, so a `USER_REFERENCE_COLUMNS_EXEMPT` entry would
  be documentation only, and would force a matching data-export exclusion in `entity-engine`. Left out; written in 0170 and the spec.
- The tenant purge's existing unit test said a retry on a purged tenant never opens a tenant context. It now opens exactly one,
  for the request, and still writes no second `purge.completed`.

## Next

- Part 2: the reconcile sweep reads the table (no look-back window), delete the audit-sibling SQL and `MONITOR_WINDOW_DAYS`,
  correct the #1203 wording about beyond-window visibility, runbook step 1.
- Tracker rows follow in a separate catch-up (#1211 is open against the same file).

## Verification

- Isolation: new `superset-erasure-requests.isolation.test.ts` (36 tests: helpers, CHECKs, unique index, RLS, no DELETE,
  retention role denied, backfill incl. a no-evidence run rolled back); erasure coverage guards, tenant-purge and
  reconcile suites pass on a freshly migrated database.
- Unit: route, queue, worker erasure and purge, `supersetErasureOwed`.

## Review round (PrabhuVijit, 2026-12-02)

- **Owner decision** on the spec's Open item 4 (Vijit's M-O1): option (a), recorded on #1212. Part 1 ships with the
  open-ended hold on an erased person's id; part 2 (close confirmed-off requests, an alert on old owed rows, an
  abandon path) is required before the next production deploy and before Stage 2.
- G1 runbook line for the symptom of a failing request write; G2 warning when a job has no `erasedAt`; G3 and S1 written
  as known limits in the spec (§Open items 6); S4 route test pins the unverified behaviour (request opened, reply says
  unverified). S2 (backfill runtime on a very large audit log) not measured; S3 done by merging main after #1209 and #1210.
