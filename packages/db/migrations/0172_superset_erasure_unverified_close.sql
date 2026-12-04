-- Migration: 0172_superset_erasure_unverified_close
-- #1217 -- docs/specs/superset-erasure-requests.md (R9, R12)
-- analytics: excluded (no new table: a flag column on superset_erasure_requests and a CHECK constraint update)
--
-- 1. superset_erasure_requests.opened_unverified: true when the request was opened while Superset's Stage 2 state
--    could not be confirmed (nothing is known to be clean). Only such a request may be closed by the sweep when
--    Superset later reports Stage 2 off. A request opened in mode full (Superset really held the account), a failed
--    one, and one made by the backfill (0171) have it false and are never closed automatically: Stage 2 being off
--    NOW says nothing about accounts that already exist. Asking again in mode full clears it (the helper ANDs it).
--    The writers (user erase route, tenant purge) set it; app_user needs UPDATE on this one column for the upsert.
--
-- 2. Audit action `superset_erasure.not_owed`: written once per request the sweep closes that way, as the system, with
--    the request's resource type and id (the subject HASH, taken before it is cleared), so a dropped debt can be
--    reconstructed. packages/audit's AuditAction gains the same value in this commit (0136 rule). This re-lists every
--    value of the constraint as it stands after 0168 (71 values): a DROP + ADD silently removes any value it does
--    not re-list, so a later migration that widens it again must carry this one's forward.
--
-- Must apply after 0168 and after any later migration that widens audit_log_action_check.
--
-- DEPLOY NOTE: the constraint is dropped and added again, which takes ACCESS EXCLUSIVE on admin_audit_log and
-- checks every row while it is held (0168 did the same). NOT VALID plus VALIDATE CONSTRAINT would not shorten that
-- here: this repo's migrator runs every pending migration in one transaction, so the stronger lock is held to the end
-- regardless (see 0037 and 0070). On a large audit log, apply this in a quiet window; count the rows first
-- (SELECT count(*) FROM admin_audit_log) to judge how long the scan will take.
--
-- DOWN MIGRATION (rollback; fails on the constraint if rows using the value added here exist: delete or keep them first;
-- admin_audit_log is append-only for app_user, so deleting them takes the database owner):
--   ALTER TABLE superset_erasure_requests DROP COLUMN opened_unverified;
--   ALTER TABLE admin_audit_log DROP CONSTRAINT audit_log_action_check;
--   ALTER TABLE admin_audit_log ADD CONSTRAINT audit_log_action_check CHECK (
--     action = ANY (ARRAY[
--       'created', 'updated', 'deleted', 'transitioned', 'restored', 'purge.completed',
--       'purge.failed', 'tag.resolved_existing_access', 'tag.auto_granted',
--       'tag.access_request_created', 'tag.fallback', 'tag.resolution_failed',
--       'tag.misuse_rate_capped', 'attachment.quarantined', 'attachment.scan_failed',
--       'transition.executed', 'transition.access_denied', 'comment.created',
--       'comment.access_denied', 'child.created', 'child.access_denied',
--       'attachment.referenced', 'attachment.reference_denied', 'ticket.viewed',
--       'ticket.view_denied', 'ticket.listed', 'workflow.listed', 'workflow_fields.listed',
--       'attachment.downloaded', 'attachment.download_denied', 'oncall.auto_assigned',
--       'oncall.no_schedule', 'oncall.skipped_explicit_assignee', 'label.assigned',
--       'label.removed', 'notification.dispatched', 'notification.channel_failed',
--       'schedule.ticket_created', 'schedule.execution_failed', 'schedule.execution_skipped',
--       'schedule.rule_paused', 'schedule.rule_resumed', 'schedule.rule_archived',
--       'reporting.query_executed', 'reporting.exported', 'reporting.guest_token_issued',
--       'reporting.guest_token_denied', 'export.requested', 'export.completed',
--       'export.failed', 'export.downloaded', 'export.download_denied',
--       'org_directory.sync_completed', 'org_directory.sync_failed',
--       'sandbox.provisioning_completed', 'sandbox.provisioning_failed',
--       'sandbox.reset_completed', 'sandbox.reset_failed', 'sandbox.delete_completed',
--       'sandbox.delete_failed', 'access.granted', 'access.updated', 'access.revoked',
--       'workflow.admins_updated', 'workflow.transition_roles_updated',
--       'workflow.transition_conditions_updated', 'workflow.state_overridden',
--       'workflow.override_policy_updated', 'superset_erasure.completed',
--       'superset_erasure.failed', 'superset_erasure.breached'
--     ])
--   );

ALTER TABLE superset_erasure_requests
  ADD COLUMN opened_unverified boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT UPDATE (opened_unverified) ON superset_erasure_requests TO app_user';
  END IF;
END
$$;

ALTER TABLE admin_audit_log DROP CONSTRAINT IF EXISTS audit_log_action_check;

ALTER TABLE admin_audit_log ADD CONSTRAINT audit_log_action_check CHECK (
    action = ANY (ARRAY[
        'created', 'updated', 'deleted', 'transitioned', 'restored', 'purge.completed',
        'purge.failed', 'tag.resolved_existing_access', 'tag.auto_granted',
        'tag.access_request_created', 'tag.fallback', 'tag.resolution_failed',
        'tag.misuse_rate_capped', 'attachment.quarantined', 'attachment.scan_failed',
        'transition.executed', 'transition.access_denied', 'comment.created',
        'comment.access_denied', 'child.created', 'child.access_denied',
        'attachment.referenced', 'attachment.reference_denied', 'ticket.viewed',
        'ticket.view_denied', 'ticket.listed', 'workflow.listed', 'workflow_fields.listed',
        'attachment.downloaded', 'attachment.download_denied', 'oncall.auto_assigned',
        'oncall.no_schedule', 'oncall.skipped_explicit_assignee', 'label.assigned',
        'label.removed', 'notification.dispatched', 'notification.channel_failed',
        'schedule.ticket_created', 'schedule.execution_failed', 'schedule.execution_skipped',
        'schedule.rule_paused', 'schedule.rule_resumed', 'schedule.rule_archived',
        'reporting.query_executed', 'reporting.exported', 'reporting.guest_token_issued',
        'reporting.guest_token_denied', 'export.requested', 'export.completed',
        'export.failed', 'export.downloaded', 'export.download_denied',
        'org_directory.sync_completed', 'org_directory.sync_failed',
        'sandbox.provisioning_completed', 'sandbox.provisioning_failed',
        'sandbox.reset_completed', 'sandbox.reset_failed', 'sandbox.delete_completed',
        'sandbox.delete_failed', 'access.granted', 'access.updated', 'access.revoked',
        'workflow.admins_updated', 'workflow.transition_roles_updated',
        'workflow.transition_conditions_updated', 'workflow.state_overridden',
        'workflow.override_policy_updated', 'superset_erasure.completed',
        'superset_erasure.failed', 'superset_erasure.breached', 'superset_erasure.not_owed'
    ])
);
