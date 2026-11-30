# 2026-11-30 — reporting audit retention index (#1190 G3)

The last open item of #1190 (the rest merged as #1194). It waited for #1187 to take a migration number,
which was `0166`, so this is `0167`.

## Done

- Migration `0167_reporting_audit_retention_index.sql`: a partial index on `admin_audit_log (created_at)
WHERE action LIKE 'reporting.%'`, also declared in the Drizzle schema. The predicate is written as the
  sweep writes it, which is what lets the planner use the index.
- A real-Postgres test checks the index exists with that predicate and that the sweep's batch query plans
  onto it (a seq scan is disabled for that plan check only, since a small table would otherwise scan).
  Both tests fail on a database migrated without 0167.

## Notes

- It is a plain `CREATE INDEX`: the migration runner wraps migrations in a transaction (same reason as
  0029), so the build blocks writes to `admin_audit_log` for one table scan. The migration header gives the
  `CONCURRENTLY` statement to run by hand first on a large deployment.
- No new table, so no RLS or grant change, and the retention role's policies (0164) are untouched.
