-- Migration: 0167_reporting_audit_retention_index
-- analytics: excluded (index only -- no new table)
--
-- #1190 G3. The reporting audit retention sweep (apps/worker/src/reporting-audit-retention.ts) selects
--   WHERE created_at < now() - <days> AND action LIKE 'reporting.%' ORDER BY created_at LIMIT <batch>
-- On admin_audit_log that is an index scan on admin_audit_log_created_at_idx that discards every
-- non-reporting row it meets, so each batch walks the whole non-reporting audit history from the oldest
-- row. A partial index on exactly the sweep's predicate holds only reporting rows, in created_at order:
-- the batch reads its candidates directly and the index stays small.
--
-- The predicate is written the way the sweep writes it (action LIKE 'reporting.%'), which is what lets
-- the planner prove the query implies it. Do not rewrite one without the other.
--
-- No RLS or grant change: the index is on an existing table, and the retention role's policies
-- (0164) are untouched.
--
-- NOT CONCURRENTLY: the migration runner (drizzle-orm's postgres-js migrator) wraps every migration in
-- a transaction, and CREATE INDEX CONCURRENTLY cannot run inside one (same reason as 0029). The build
-- takes a SHARE lock on admin_audit_log, which blocks writes to it until it finishes; it is one scan
-- of the table. For a large deployment, create it by hand first with
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS admin_audit_log_reporting_created_idx
--     ON admin_audit_log (created_at) WHERE action LIKE 'reporting.%';
-- and the IF NOT EXISTS below makes this migration a no-op.
--
-- DOWN MIGRATION (rollback):
--   DROP INDEX IF EXISTS admin_audit_log_reporting_created_idx;

CREATE INDEX IF NOT EXISTS admin_audit_log_reporting_created_idx
  ON admin_audit_log (created_at)
  WHERE action LIKE 'reporting.%';
