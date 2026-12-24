-- ============================================================
-- Migration: 0188_outbox_events_instance_idx
-- An index for the two "already written for this instance" checks on outbox_events (#1509, #1510)
-- analytics: excluded (no new table: an index on outbox_events)
-- ============================================================
--
-- DOWN MIGRATION (rollback): the index is only a speed-up, nothing depends on it.
--   DROP INDEX IF EXISTS outbox_events_instance_idx;
--
-- Why: the overdue and approaching due-date workers (#1509) and the SLA breacher (#1510) each ask
-- "is there already an event of this type for this instance (and this due date or state)?" before they
-- write or fire. The filter is on `payload ->> 'instanceId'`, and the only indexes on outbox_events are
-- on the delivery columns, so every job read the tenant's whole outbox, and the due-date workers do it
-- while holding a per-instance advisory lock. Delivered rows stay for RETENTION_DEFAULT_DAYS (90 by
-- default, docs/specs/retention-classes.md), so the scan grows with the tenant.
--
-- The index key is (tenant_id, event_type, instanceId). A job then reads only the few rows for one
-- instance and one event type, and the remaining conditions (dueDate, stateName) filter that handful.
-- It is not partial on event_type: the queries bind the event type as a parameter, and a partial index
-- is not used for a parameter whose value the planner has not fixed.
--
-- Locking: CREATE INDEX takes a SHARE lock on outbox_events for the whole build. Reads continue; every
-- insert, update and delete on the table waits, and the outbox is written by every transition, so the
-- build time is a pause in event writes. The build is one scan of the table (up to 90 days of delivered
-- rows plus the undelivered ones), which is seconds to a few minutes at the sizes seen so far, and
-- lock_timeout does not bound it. CREATE INDEX CONCURRENTLY would avoid the pause, but this runner
-- cannot run it inside its transaction (db-conventions). lock_timeout makes the migration fail and be
-- retried when it cannot get the lock, instead of queueing every write behind a long transaction. Run
-- it in a quiet period on a large installation; a database too large for this is not a fit for this
-- runner (db-conventions).
SET LOCAL lock_timeout = '5s';
CREATE INDEX IF NOT EXISTS outbox_events_instance_idx
  ON outbox_events (tenant_id, event_type, (payload ->> 'instanceId'));
SET LOCAL lock_timeout = DEFAULT;
