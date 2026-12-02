# 2026-12-02 — The Superset erasure sweep reads the requests table (#1217, part 2 of #1212)

Part 1 (#1213, merged 2026-12-02) recorded what Superset still owes in `superset_erasure_requests`, but the sweep still
read the audit log. Owner decision (option a, #1212): part 1 ships with an erased person's id held without a time limit,
and this part removes that open end. Spec: `docs/specs/superset-erasure-requests.md` (R7 to R11).

## Done

- **Sweep** reads the table: open requests re-queued (subject from the row), failed ones counted, no look-back window,
  `breached_at` plus the audit row written once in one transaction. The audit-sibling SQL, `MONITOR_WINDOW_DAYS` and
  `clearSupersetSweptAt` are gone.
- **Confirmed-off close** (narrowed by the security review, see below): Superset's own fresh `ok` report of Stage 2 off
  closes the open requests that were opened while unverified and made 5 minutes before the check, clears the ids, and leaves
  a `superset_erasure.not_owed` audit row with the hash (`outcome="not_owed"`). `SUPERSET_DEPLOYMENT=off` closes nothing.
- **Unverified is visible**: the sweep reads and publishes in every mode, so a request opened while Superset's state was
  unverified is aged and covered by the existing 7-day and 25-day alerts (it was invisible before).
- **Abandon path**: the runbook statement (reason and operator required in `summary`), run verbatim by an isolation test.
- Docs: runbook sections (lasting record, 30-day section, per-mode behaviour, step 1, failed-request query) read the table;
  the #1203 claim about visibility beyond 90 days is corrected in the CHANGELOG, the runbook and the older spec.

## Security review (blocking finding, fixed before the PR)

My first version closed every open request when Superset reported Stage 2 off. The reviewer pointed out that `stage2` is
`bool(SUPERSET_OAUTH_CLIENT_ID)`, a present-tense config switch, not a statement about accounts that already exist: one
missing env var on both sides would have closed every tenant's debts, failed ones and full-mode ones included, and cleared the
ids for good. Fixed with `opened_unverified` (only requests opened while nothing was known to be clean can be closed), an
`outcome: ok` requirement, a 5-minute margin before the check, and the audit row. Not done: signing the Redis self-check
value (a forged key can now only close requests that were never known to be owed).

## Found while doing it

- The old claim that a breach marker kept an erasure visible past day 90 was wrong in the same way as the thing it was
  patching: the marker was an audit row, and the retention sweep deletes those too.
- The two partial indexes of migration 0169 (on `admin_audit_log`) are no longer read by anything. Left for a later migration;
  they only cost a little on audit writes.
- Every old isolation case that seeded rows older than 90 days into `admin_audit_log` (the source of the flake behind #1212)
  is gone: the new tests seed the table, which the retention sweep cannot touch.

## Not done

- No platform-admin route or new audit action for abandoning a request (the SQL statement is the path; a route can follow).
- S2 from the #1213 review (backfill runtime on a very large audit log) is still unmeasured.

## Verification

- Unit: reconcile (36), plus the redis, db and worker suites. Isolation: the new `superset-erasure-reconcile` file runs
  the sweep against real Postgres (any age, failed pile, breach once, confirmed-off close, abandon statement, grace period,
  tenant isolation).
