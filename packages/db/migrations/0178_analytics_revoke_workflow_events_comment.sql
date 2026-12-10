-- Migration: 0178_analytics_revoke_workflow_events_comment
-- analytics: excluded (no new table: withdraws one column grant from analytics_user)
--
-- DOWN MIGRATION (rollback):
--   GRANT SELECT (comment) ON workflow_events TO analytics_user;
--
-- `workflow_events.comment` is text a person typed on a transition or a ticket. It can name people or
-- hold anything, and unlike a field tagged `pii` or `financial` the platform cannot mask it. Migration
-- 0118 kept it granted because "all five datasets read it"; none does now (the datasets read
-- `event_type`, never the text), so the grant only let anyone with SQL access in Superset read every
-- comment in their tenant. Owner decision 2026-12-09, option A (docs/specs/reporting-metadata-masking-repair.md OQ-1).
-- A future report on comment text needs a deliberate grant, edited into the grant-set test in the same PR.
--
-- Locking: a column privilege change reads and updates the table's catalog row only; it takes no lock
-- that blocks the table's readers or writers.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analytics_user') THEN
    EXECUTE 'REVOKE SELECT (comment) ON workflow_events FROM analytics_user';
  END IF;
END
$$;
