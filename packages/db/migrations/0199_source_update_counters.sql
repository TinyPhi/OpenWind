-- analytics: excluded (service source-update health counters, no business data)
--
-- ============================================================
-- Migration: 0199_source_update_counters
-- Integration contract T5 (docs/specs/integration-contract.md R5, V10):
-- per-service counters for ignored source updates and revision conflicts,
-- plus the timestamp of the last applied source update (for R14 health).
-- ============================================================
--
-- DOWN MIGRATION (rollback):
--   ALTER TABLE registered_services
--     DROP COLUMN IF EXISTS last_source_update_at,
--     DROP COLUMN IF EXISTS revision_conflict_count,
--     DROP COLUMN IF EXISTS ignored_source_updates_count;
--
-- RLS: no new table. registered_services already has ENABLE + FORCE ROW LEVEL SECURITY
-- (migration 0187), covering every column.
-- No user id column; GDPR erasure needs no change.
--
-- Locking: registered_services is small (a handful of rows per tenant). Adding NOT NULL
-- columns with constant defaults (0) is metadata-only in Postgres 11+.

SET LOCAL lock_timeout = '5s';

ALTER TABLE registered_services
  ADD COLUMN IF NOT EXISTS ignored_source_updates_count bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS revision_conflict_count bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_source_update_at timestamptz;

COMMENT ON COLUMN registered_services.ignored_source_updates_count IS
  'Count of source updates not applied due to older_revision or same_revision (integration contract R5, V10).';
COMMENT ON COLUMN registered_services.revision_conflict_count IS
  'Count of source updates refused with 409 SOURCE_REVISION_CONFLICT (integration contract R5, V10).';
COMMENT ON COLUMN registered_services.last_source_update_at IS
  'Timestamp of the most recent source update applied for this service.';

SET LOCAL lock_timeout = DEFAULT;
