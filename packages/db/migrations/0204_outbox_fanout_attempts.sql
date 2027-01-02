-- ============================================================
-- Migration: 0204_outbox_fanout_attempts
-- G-9 (#1604): persist event-subscription fan-out retry count and backoff
-- timestamp on outbox_events so worker restarts and multiple replicas share
-- retry state and dead-letter reliably after MAX_FANOUT_ATTEMPTS.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- ALTER TABLE "outbox_events" DROP COLUMN IF EXISTS "fanout_next_retry_at";
-- ALTER TABLE "outbox_events" DROP COLUMN IF EXISTS "fanout_attempts";
--
-- Locking:
--   - outbox_events (in LARGE_TABLES): ADD COLUMN with constant default 0 /
--     nullable is metadata-only in Postgres 11+ (no table rewrite or scan) and
--     takes ACCESS EXCLUSIVE briefly. Guarded by SET LOCAL lock_timeout = '5s'.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "outbox_events"
  ADD COLUMN "fanout_attempts" integer NOT NULL DEFAULT 0,
  ADD COLUMN "fanout_next_retry_at" timestamp with time zone;

SET LOCAL lock_timeout = DEFAULT;
