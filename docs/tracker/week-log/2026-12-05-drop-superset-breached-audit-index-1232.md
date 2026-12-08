# 2026-12-05 — drop the unused breached-marker index on admin_audit_log (#1232)

#1232 (a follow-up from #1218) asked to drop the two partial indexes migration 0169 added to `admin_audit_log` for the
old Superset erasure reconcile sweep, on the grounds that nothing reads them since #1217 moved the sweep to
`superset_erasure_requests`. The check the issue asks for ("confirm that no query relies on them") was done first, and
it split the two indexes.

## Done

- **Migration 0173** drops `admin_audit_log_superset_breached_idx` (`action = 'superset_erasure.breached'`, 8 kB). The
  sweep only writes that row now, and the breach is also `breached_at` on the request. `DROP INDEX IF EXISTS`; the
  rollback is the 0169 statement, in the migration's comment and checked to run.
- **Kept** `admin_audit_log_erasure_source_idx` (80 kB): `queryAuditLog`, behind `GET /admin/audit`, still uses it when
  an admin filters by `action=deleted` + `resourceType=user` or `purge.completed`.
- **Isolation test** `apps/worker/tests/isolation/audit-log-superset-indexes.isolation.test.ts`: the dropped index is gone,
  the kept one exists with both predicates and is what the planner picks for the deleted-user listing, and a filter on the
  dropped index's action still answers.

## Measured (Postgres 17.5, synthetic)

A 2M-row `admin_audit_log` (one tenant 1.5M rows, 40% `user`-typed) with the table's other real indexes, the shape of
`queryAuditLog` for one tenant (`ORDER BY created_at DESC, id DESC LIMIT 51`), literal values so the planner can match a
partial predicate:

| filter                       | with the index | without it                |
| ---------------------------- | -------------- | ------------------------- |
| `deleted` + `user`           | 0.013 ms       | 99 ms                     |
| `purge.completed` + `tenant` | 0.004 ms       | 53 ms                     |
| `superset_erasure.breached`  | 0.004 ms       | 33 ms (parallel seq scan) |

Write cost: the two indexes are 80 kB and 8 kB; inserting 1M rows took 10.01 s with both and 9.96 s without (+0.5%, inside
the 9.76 to 10.28 s spread). Their predicates match about 0.1% of rows.

## Decisions kept for the owner

- Dropping only the breached index is a judgement call, taken because it serves the least-used view and the sweep it was
  built for no longer reads the audit log. Dropping `erasure_source_idx` as well, or keeping both, are both reasonable;
  the first is one more `DROP INDEX`.
- 0169 itself is not edited (it is history), so its comment still describes the indexes as the sweep's.

## Verification

- All 174 migrations applied with the repo's migrator to a fresh Postgres (superuser `platform`, `analytics_user` role, as
  in CI); the table ends with `admin_audit_log_erasure_source_idx` and without `admin_audit_log_superset_breached_idx`.
- The isolation test passes on that database (4 tests) and was run against four states: after the documented rollback
  (fails on "no longer has the index"), after migration (passes), with the kept index dropped (fails on two tests), and with
  the kept index restored (passes).
- `packages/db` `migration-journal.test.ts` (entry numbering and a strictly increasing `when`).
