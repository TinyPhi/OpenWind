-- Migration: 0180_files_scan_status_unscanned
-- analytics: excluded (no new table: a CHECK constraint on files)
--
-- DOWN MIGRATION (rollback): first move the rows that use the new value, then restore the old rule:
--   UPDATE files SET scan_status = 'pending' WHERE scan_status = 'unscanned';
--   ALTER TABLE files DROP CONSTRAINT files_scan_status_check;
--   ALTER TABLE files ADD CONSTRAINT files_scan_status_check
--     CHECK (scan_status IN ('pending', 'clean', 'quarantined', 'scan_failed', 'deleted'));
--
-- With SKIP_AV_SCAN=true (a laptop or presenter-only demo) an upload used to be stored as `clean`, which
-- is indistinguishable from a file that passed a scan: a demo database copied to a server that scans
-- would carry files never checked (#1340). They are now stored as `unscanned`, served only while the
-- setting stays true. Existing rows are not changed: a `clean` row cannot be told apart after the fact.
--
-- Locking: the new rule is a superset of the old one, but ADD CONSTRAINT re-checks every row of `files`
-- under an ACCESS EXCLUSIVE lock, and DROP CONSTRAINT queues behind a long reader (the scan is a
-- read of one text column, short for a table of this size). lock_timeout makes the migration fail and
-- be retried instead of blocking uploads behind a stuck transaction.
SET LOCAL lock_timeout = '5s';
ALTER TABLE files DROP CONSTRAINT files_scan_status_check;
ALTER TABLE files ADD CONSTRAINT files_scan_status_check
  CHECK (scan_status IN ('pending', 'clean', 'quarantined', 'scan_failed', 'deleted', 'unscanned'));
-- The migrations of a batch share one transaction: give later ones back the session's lock wait.
RESET lock_timeout;
