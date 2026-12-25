-- ============================================================
-- Migration: 0190_admin_audit_log_api_key_idx
-- An index for the Third-Party Access Log's key filter on a service key's rows (#1473)
-- analytics: excluded (no new table: an index on admin_audit_log)
-- ============================================================
--
-- DOWN MIGRATION (rollback): the index is only a speed-up, nothing depends on it.
--   DROP INDEX IF EXISTS admin_audit_log_tenant_api_key_idx;
--
-- Why: a call made with a service key is stored with the service as actor_id and the key's id in
-- metadata.apiKeyId (#1473). The Access Log's `application` (key id) filter therefore matches
-- `actor_id IN (...) OR metadata ->> 'apiKeyId' IN (...)` (queryAuditLog's actorOrApiKeyId). The first
-- arm uses audit_log_tenant_actor_idx; the second had no index, so the planner could not use either
-- for the OR and read the tenant's whole audit log. Detail rows stay for the access-log retention
-- window (90 days by default), so that read grows with the tenant.
--
-- The index key is (tenant_id, metadata ->> 'apiKeyId'), so the planner can combine the two indexes
-- with a BitmapOr and read only the rows of the given keys. It is not partial: most rows have no
-- apiKeyId, and a partial predicate must be proven from the query's IN list, which is not worth the
-- risk of the planner skipping the index.
--
-- Locking: CREATE INDEX takes a SHARE lock on admin_audit_log for the whole build. Reads continue;
-- every insert waits, and the audit log is written by every audited mutation, so the build time is a
-- pause in audited writes. The build is one scan of the table (the retention window of detail rows),
-- which is seconds to a few minutes at the sizes seen so far, and lock_timeout does not bound it.
-- CREATE INDEX CONCURRENTLY would avoid the pause, but this runner cannot run it inside its
-- transaction (db-conventions). lock_timeout makes the migration fail and be retried when it cannot
-- get the lock, instead of queueing every write behind a long transaction. Run it in a quiet period on
-- a large installation; a database too large for this is not a fit for this runner (db-conventions).
SET LOCAL lock_timeout = '5s';
CREATE INDEX IF NOT EXISTS admin_audit_log_tenant_api_key_idx
  ON admin_audit_log (tenant_id, (metadata ->> 'apiKeyId'));
SET LOCAL lock_timeout = DEFAULT;
