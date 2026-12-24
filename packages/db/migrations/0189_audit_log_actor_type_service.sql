-- ============================================================
-- Migration: 0189_audit_log_actor_type_service
-- #1473 -- Service API keys (PR 3 of 3): allow actor_type = 'service' in admin_audit_log
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- -- Ensure no 'service' rows exist before narrowing the CHECK constraint.
-- ALTER TABLE "admin_audit_log" DROP CONSTRAINT IF EXISTS "audit_log_actor_type_check";
-- ALTER TABLE "admin_audit_log"
--   ADD CONSTRAINT "audit_log_actor_type_check"
--   CHECK ("actor_type" IN ('user', 'api_key', 'system'));
--
-- Additive CHECK widening only: no table rewrite, no new column, no RLS change.
-- Uses DROP CONSTRAINT + ADD CONSTRAINT NOT VALID + VALIDATE CONSTRAINT so
-- readers/writers are not blocked while existing rows are verified.
--
-- Locking: admin_audit_log takes ACCESS EXCLUSIVE briefly for DROP CONSTRAINT
-- and ADD CONSTRAINT NOT VALID (metadata-only, milliseconds; guarded by
-- SET LOCAL lock_timeout = '2s' so it aborts cleanly instead of queuing behind
-- long readers). VALIDATE CONSTRAINT then scans existing rows under
-- SHARE UPDATE EXCLUSIVE, which does not block reads or writes.

SET LOCAL lock_timeout = '2s';

ALTER TABLE "admin_audit_log"
  DROP CONSTRAINT IF EXISTS "audit_log_actor_type_check";

ALTER TABLE "admin_audit_log"
  ADD CONSTRAINT "audit_log_actor_type_check"
  CHECK ("actor_type" IN ('user', 'api_key', 'service', 'system')) NOT VALID;

ALTER TABLE "admin_audit_log"
  VALIDATE CONSTRAINT "audit_log_actor_type_check";
