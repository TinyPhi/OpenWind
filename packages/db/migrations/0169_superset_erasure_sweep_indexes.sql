-- Migration: 0169_superset_erasure_sweep_indexes
-- analytics: excluded (indexes only -- no new table)
--
-- #1195 S-N3 (review of #1182). The Superset erasure reconcile sweep
-- (apps/worker/src/superset-erasure-reconcile.ts) reads a tenant's `user` `deleted` and tenant
-- `purge.completed` audit rows every 5 minutes. admin_audit_log has no index on that predicate, so
-- the planner narrows by (tenant_id, resource_type) through audit_log_tenant_resource_idx. That is
-- fast until a tenant has a very large number of audit rows whose resource type is `user`: measured
-- on a 4M-row table (1M of them `user`-typed) the query fell back to a parallel seq scan and took
-- 1214 ms, every sweep, per tenant. With the index below it takes 2.5 ms, and the index is 32 kB.
--
-- Two partial indexes, each holding only rows the sweep looks for, so neither adds write cost to the
-- bulk of audit rows:
--   * admin_audit_log_erasure_source_idx   -- the rows an erasure is owed for.
--   * admin_audit_log_superset_breached_idx -- the 30-day breach markers (0168), which keep an
--     unfinished erasure in the sweep past the 90-day window.
-- The predicates are written the way the sweep writes them: the planner can only use a partial
-- index when the query implies its predicate, so do not rewrite one without the other.
--
-- No RLS or grant change: both are indexes on an existing table.
--
-- NOT CONCURRENTLY: the migration runner wraps every migration in a transaction, and CREATE INDEX
-- CONCURRENTLY cannot run inside one (same reason as 0029 and 0167). The builds take a SHARE lock
-- on admin_audit_log, which blocks writes to it until they finish; each is one scan of the table.
-- For a large deployment, create them by hand first with CREATE INDEX CONCURRENTLY IF NOT EXISTS
-- (same names and definitions as below) and this migration becomes a no-op.
--
-- DOWN MIGRATION (rollback):
--   DROP INDEX IF EXISTS admin_audit_log_erasure_source_idx;
--   DROP INDEX IF EXISTS admin_audit_log_superset_breached_idx;

CREATE INDEX IF NOT EXISTS admin_audit_log_erasure_source_idx
  ON admin_audit_log (tenant_id, created_at)
  WHERE (resource_type = 'user' AND action = 'deleted')
     OR (resource_type = 'tenant' AND action = 'purge.completed');

CREATE INDEX IF NOT EXISTS admin_audit_log_superset_breached_idx
  ON admin_audit_log (tenant_id, created_at)
  WHERE action = 'superset_erasure.breached';
