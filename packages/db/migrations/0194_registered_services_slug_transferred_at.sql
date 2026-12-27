-- analytics: excluded (source_slug_transferred_at is service registry metadata, no business data)
--
-- ============================================================
-- Migration: 0194_registered_services_slug_transferred_at
-- Integration contract T3, Slice C (docs/specs/integration-contract.md D3, R2):
-- records when a registered service received its source_slug via admin transfer.
-- Work items with closed_at <= source_slug_transferred_at are read-only to the
-- successor (403 SOURCE_TRANSFERRED_READ_ONLY; fail-closed <= comparison).
-- ============================================================
--
-- DOWN MIGRATION (rollback):
--   ALTER TABLE registered_services
--     DROP COLUMN IF EXISTS source_slug_transferred_at;
--
-- RLS: no new table. registered_services already has ENABLE + FORCE ROW LEVEL SECURITY
-- (migration 0187), covering every column.
-- No user id column; GDPR erasure needs no change.
--
-- Locking: registered_services is small (a handful of rows per tenant). Adding a
-- nullable column with no default is a catalogue-only change under ACCESS EXCLUSIVE.

SET LOCAL lock_timeout = '5s';

ALTER TABLE registered_services
  ADD COLUMN IF NOT EXISTS source_slug_transferred_at timestamptz;

COMMENT ON COLUMN registered_services.source_slug_transferred_at IS
  'Timestamp when this service received its current source_slug via admin transfer (NULL if minted or set directly). Cleared when source_slug is released.';

SET LOCAL lock_timeout = DEFAULT;
