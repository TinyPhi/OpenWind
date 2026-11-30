# 2026-11-30 — Superset erasure: breach record and sweep indexes (#1195 G-N4, S-N3)

Two of the items left in #1195 after #1198, done together because the breach marker makes the sweep
read from marker rows, which is only cheap with the index S-N3 asks about.

## Done

- **G-N4** `superset_erasure.breached` audit action (migration `0168`, which re-lists every value of
  `audit_log_action_check`; `packages/audit` type and both exhaustive maps in the same commit). The
  sweep writes it once per erasure still open 30 days after its row, in one transaction per tenant, and
  counts `outcome="breached"`. An erasure with a marker and no completed record stays listed and
  retried past the 90-day window; a terminally failed one stays listed, not re-queued. A re-deletion
  after a breach is a new episode with no marker. A marker names the row it was written for
  (`metadata.sourceAuditId`): a time-ordered match alone let an older open episode's marker cover a later
  one created before it, which the medium review caught.
  New critical alert `SupersetErasureBreached` with a promtool case.
- **S-N3** Measured, not guessed. On a 4M-row `admin_audit_log` (939 MB) the sweep query took 2.4 ms
  because `audit_log_tenant_resource_idx` narrows by `(tenant_id, resource_type)`. With 1M more
  `user`-typed audit rows it became a parallel seq scan at **1214 ms**, per tenant, every 5 minutes.
  `0169` adds two partial indexes (the sweep's source rows, and the breach markers): 2.5 ms, 32 kB.

## Found while fixing

- The first sweep after this ships marks every erasure already between 30 and 90 days open (one
  transaction per tenant, at most 500 rows per read; the `breached` counter jumps by that count once). An erasure already older than 90 days has no marker and stays out of the sweep.
- The marker write runs in the sweep, which is a single repeatable job, so two sweeps do not race to mark
  the same row; a duplicate marker would be harmless, as the sweep only asks whether one exists.

## Not done

- G-N5 (per-tenant count floor) and S-N1, S-N2 (stale-snapshot alert, callback error logging) are a
  separate PR: no migration, and they touch the Redis snapshot, not the audit log.

## Verification

- Real Postgres on a freshly migrated database: 24 reconcile isolation tests (breach at 29, 31 and 100
  days, marked and unmarked, terminal failure, completed, re-deletion; both indexes exist and the source
  query plans onto the index). The four breach tests fail without the sweep change.
