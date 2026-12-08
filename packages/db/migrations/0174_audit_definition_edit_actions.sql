-- Migration: 0174_audit_definition_edit_actions
-- #1248 -- ADR-028 Decision 3
-- analytics: excluded (no new table: a CHECK constraint update only)
--
-- Audit actions for edits to a definition, so "which rules were in force on date X" is answerable from
-- the audit log instead of from versions: workflow.state_added / state_updated / state_removed,
-- workflow.sla_hours_updated, workflow.transition_added / transition_removed, and
-- entity_field.added / updated / removed. packages/audit's AuditAction gains the same values in this
-- commit (0136 rule: type and constraint change together). The entries carry definition values only
-- (names, labels, SLA hours, field configuration), never record data.
--
-- Re-lists every value of the constraint as it stands after 0172 (72 values): a DROP + ADD silently
-- removes any value it does not re-list, so a later migration that widens it again must carry this one's forward.
--
-- Must apply after 0172 and after any later migration that widens audit_log_action_check.
--
-- DEPLOY NOTE: the constraint is dropped and added again, which takes ACCESS EXCLUSIVE on admin_audit_log and
-- checks every row while it is held (0168 and 0172 did the same). This repo's migrator runs every pending
-- migration in one transaction, so NOT VALID plus VALIDATE CONSTRAINT would not shorten that. On a large audit
-- log, apply this in a quiet window; count the rows first (SELECT count(*) FROM admin_audit_log).
--
-- DOWN MIGRATION (rollback; fails on the constraint if rows using the values added here exist: delete or keep
-- them first; admin_audit_log is append-only for app_user, so deleting them takes the database owner):
--   ALTER TABLE admin_audit_log DROP CONSTRAINT audit_log_action_check;
--   ALTER TABLE admin_audit_log ADD CONSTRAINT audit_log_action_check CHECK (
--     action = ANY (ARRAY[
--       'created', 'updated', 'deleted', 'transitioned', 'restored', 'purge.completed',
--       'purge.failed', 'tag.resolved_existing_access', 'tag.auto_granted',
--       'tag.access_request_created', 'tag.fallback', 'tag.resolution_failed',
--       'tag.misuse_rate_capped', 'attachment.quarantined', 'attachment.scan_failed',
--       'transition.executed', 'transition.access_denied', 'comment.created',
--       'comment.access_denied', 'child.created', 'child.access_denied', 'attachment.referenced',
--       'attachment.reference_denied', 'ticket.viewed', 'ticket.view_denied', 'ticket.listed',
--       'workflow.listed', 'workflow_fields.listed', 'attachment.downloaded',
--       'attachment.download_denied', 'oncall.auto_assigned', 'oncall.no_schedule',
--       'oncall.skipped_explicit_assignee', 'label.assigned', 'label.removed',
--       'notification.dispatched', 'notification.channel_failed', 'schedule.ticket_created',
--       'schedule.execution_failed', 'schedule.execution_skipped', 'schedule.rule_paused',
--       'schedule.rule_resumed', 'schedule.rule_archived', 'reporting.query_executed',
--       'reporting.exported', 'reporting.guest_token_issued', 'reporting.guest_token_denied',
--       'export.requested', 'export.completed', 'export.failed', 'export.downloaded',
--       'export.download_denied', 'org_directory.sync_completed', 'org_directory.sync_failed',
--       'sandbox.provisioning_completed', 'sandbox.provisioning_failed',
--       'sandbox.reset_completed', 'sandbox.reset_failed', 'sandbox.delete_completed',
--       'sandbox.delete_failed', 'access.granted', 'access.updated', 'access.revoked',
--       'workflow.admins_updated', 'workflow.transition_roles_updated',
--       'workflow.transition_conditions_updated', 'workflow.state_overridden',
--       'workflow.override_policy_updated', 'superset_erasure.completed',
--       'superset_erasure.failed', 'superset_erasure.breached', 'superset_erasure.not_owed'
--     ])
--   );

ALTER TABLE admin_audit_log DROP CONSTRAINT IF EXISTS audit_log_action_check;

ALTER TABLE admin_audit_log ADD CONSTRAINT audit_log_action_check CHECK (
    action = ANY (ARRAY[
        'created', 'updated', 'deleted', 'transitioned', 'restored', 'purge.completed',
        'purge.failed', 'tag.resolved_existing_access', 'tag.auto_granted',
        'tag.access_request_created', 'tag.fallback', 'tag.resolution_failed',
        'tag.misuse_rate_capped', 'attachment.quarantined', 'attachment.scan_failed',
        'transition.executed', 'transition.access_denied', 'comment.created',
        'comment.access_denied', 'child.created', 'child.access_denied', 'attachment.referenced',
        'attachment.reference_denied', 'ticket.viewed', 'ticket.view_denied', 'ticket.listed',
        'workflow.listed', 'workflow_fields.listed', 'attachment.downloaded',
        'attachment.download_denied', 'oncall.auto_assigned', 'oncall.no_schedule',
        'oncall.skipped_explicit_assignee', 'label.assigned', 'label.removed',
        'notification.dispatched', 'notification.channel_failed', 'schedule.ticket_created',
        'schedule.execution_failed', 'schedule.execution_skipped', 'schedule.rule_paused',
        'schedule.rule_resumed', 'schedule.rule_archived', 'reporting.query_executed',
        'reporting.exported', 'reporting.guest_token_issued', 'reporting.guest_token_denied',
        'export.requested', 'export.completed', 'export.failed', 'export.downloaded',
        'export.download_denied', 'org_directory.sync_completed', 'org_directory.sync_failed',
        'sandbox.provisioning_completed', 'sandbox.provisioning_failed', 'sandbox.reset_completed',
        'sandbox.reset_failed', 'sandbox.delete_completed', 'sandbox.delete_failed',
        'access.granted', 'access.updated', 'access.revoked', 'workflow.admins_updated',
        'workflow.transition_roles_updated', 'workflow.transition_conditions_updated',
        'workflow.state_overridden', 'workflow.override_policy_updated',
        'superset_erasure.completed', 'superset_erasure.failed', 'superset_erasure.breached',
        'superset_erasure.not_owed', 'workflow.state_added', 'workflow.state_updated',
        'workflow.state_removed', 'workflow.sla_hours_updated', 'workflow.transition_added',
        'workflow.transition_removed', 'entity_field.added', 'entity_field.updated',
        'entity_field.removed'
    ])
);
