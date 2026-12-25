-- ============================================================
-- Migration: 0189_audit_log_actor_type_service
-- #1473 -- Service API keys (PR 3 of 3): allow actor_type = 'service' in admin_audit_log
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- -- Only while no actor_type = 'service' row exists. Once one does, keep the CHECK widened:
-- -- narrowing it would fail on those rows, and audit rows are never deleted to make it pass.
-- ALTER TABLE "admin_audit_log" DROP CONSTRAINT IF EXISTS "audit_log_actor_type_check";
-- ALTER TABLE "admin_audit_log"
--   ADD CONSTRAINT "audit_log_actor_type_check"
--   CHECK ("actor_type" IN ('user', 'api_key', 'system'));
--
-- Additive CHECK widening only: no table rewrite, no new column, no RLS change.
--
-- Locking: the migration runner (drizzle) applies every pending file in ONE
-- transaction. DROP CONSTRAINT and ADD CONSTRAINT ... NOT VALID take
-- ACCESS EXCLUSIVE on admin_audit_log, and that lock is held until the run
-- commits, so VALIDATE CONSTRAINT scans the existing rows while the table is
-- still locked: audit-log reads and writes wait for the scan. NOT VALID +
-- VALIDATE is kept so the file stays correct if it is ever run on its own,
-- where VALIDATE's SHARE UPDATE EXCLUSIVE would not block. Deploy at a quiet time
-- (runbook: docs/runbooks/service-api-keys.md, "Deploying migration 0189").
--
-- SET LOCAL lock_timeout = '2s' bounds the wait to TAKE the lock, so the run
-- aborts and rolls back instead of queuing behind long readers. It is reset at
-- the end of this file: SET LOCAL lasts for the whole transaction, so it would
-- otherwise apply to every later migration in the same run.

SET LOCAL lock_timeout = '2s';

ALTER TABLE "admin_audit_log"
  DROP CONSTRAINT IF EXISTS "audit_log_actor_type_check";

ALTER TABLE "admin_audit_log"
  ADD CONSTRAINT "audit_log_actor_type_check"
  CHECK ("actor_type" IN ('user', 'api_key', 'service', 'system')) NOT VALID;

ALTER TABLE "admin_audit_log"
  VALIDATE CONSTRAINT "audit_log_actor_type_check";

SET LOCAL lock_timeout = DEFAULT;
