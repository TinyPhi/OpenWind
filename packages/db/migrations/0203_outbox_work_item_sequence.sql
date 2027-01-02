-- ============================================================
-- Migration: 0203_outbox_work_item_sequence
-- ES4 (#1604, docs/specs/event-subscriptions.md R5): every outbox event that is published to event
-- subscriptions gets its work item's next sequence number inside the transaction that writes it.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- DROP TRIGGER IF EXISTS "outbox_events_assign_sequence" ON "outbox_events";
-- DROP FUNCTION IF EXISTS "outbox_events_assign_sequence"();
-- ALTER TABLE "outbox_events" DROP COLUMN IF EXISTS "work_item_sequence";
-- ALTER TABLE "work_item_event_sequences" ADD CONSTRAINT "work_item_event_sequences_tenant_id_fkey"
--   FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;
--
-- Previous release: still runs on this schema. It never names the new column, and the trigger fills
-- it in without any change to the insert.
--
-- Locking:
--   - outbox_events (in LARGE_TABLES): ADD COLUMN (nullable, no default: metadata only, no rewrite or
--     scan) takes ACCESS EXCLUSIVE, and CREATE TRIGGER takes SHARE ROW EXCLUSIVE. Neither depends on
--     the number of rows. Guarded by SET LOCAL lock_timeout = '5s'.
--   - work_item_event_sequences and tenants: DROP CONSTRAINT takes ACCESS EXCLUSIVE on both for a
--     catalogue change only, under the same lock_timeout.
--
-- Rows written before this migration keep NULL.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "outbox_events" ADD COLUMN "work_item_sequence" bigint;

-- The counter is now written by every change to a work item, so it follows entity_instances and
-- outbox_events, which have no foreign key to tenants: bookkeeping must not add a way for the change to
-- fail, or a lock on the tenant's row. tenant-purge.ts deletes the counters explicitly.
ALTER TABLE "work_item_event_sequences"
  DROP CONSTRAINT IF EXISTS "work_item_event_sequences_tenant_id_fkey";

-- Why a trigger: several packages write these events, and one that forgot to number its event would
-- silently break the order a receiver relies on.
--
-- Why this gives commit order: the upsert locks the work item's counter row until the transaction
-- ends, so a second writer for the same item waits and is numbered after the first has committed.
-- created_at cannot do this: now() is the transaction's start time, and equal for all its rows.
--
-- Runs as the caller (no SECURITY DEFINER), so row-level security on the counter still applies.
CREATE FUNCTION "outbox_events_assign_sequence"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  item text := NEW.payload ->> 'instanceId';
BEGIN
  -- A payload without a usable id is not published. It must not fail the change that wrote it.
  IF item IS NULL
     OR item !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    NEW.work_item_sequence := NULL;
    RETURN NEW;
  END IF;

  INSERT INTO public.work_item_event_sequences AS s (tenant_id, work_item_id, last_sequence)
  VALUES (NEW.tenant_id, item::uuid, 1)
  ON CONFLICT (tenant_id, work_item_id)
  DO UPDATE SET last_sequence = s.last_sequence + 1
  RETURNING s.last_sequence INTO NEW.work_item_sequence;

  RETURN NEW;
END
$$;

CREATE TRIGGER "outbox_events_assign_sequence"
  BEFORE INSERT ON "outbox_events"
  FOR EACH ROW
  WHEN (NEW.event_type IN (
    'entity.created',
    'entity.assigned',
    'entity.unassigned',
    'workflow.transitioned',
    'workflow.sla_breached'
  ))
  EXECUTE FUNCTION "outbox_events_assign_sequence"();

SET LOCAL lock_timeout = DEFAULT;
