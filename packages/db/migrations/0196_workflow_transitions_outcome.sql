-- ============================================================
-- Migration: 0196_workflow_transitions_outcome
-- Transition outcomes (#1592, docs/specs/transition-outcomes.md) and
-- T20 remainder (#1607, integration contract R17):
-- adds nullable outcome (CHECK on the five fixed values) and
-- service_permitted_cleared_at / service_permitted_cleared_by to
-- workflow_transitions, and widens admin_audit_log's action CHECK with
-- workflow.transition_outcome_updated.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
--   ALTER TABLE workflow_transitions
--     DROP CONSTRAINT IF EXISTS workflow_transitions_outcome_check,
--     DROP COLUMN IF EXISTS service_permitted_cleared_by,
--     DROP COLUMN IF EXISTS service_permitted_cleared_at,
--     DROP COLUMN IF EXISTS outcome;
--   admin_audit_log is append-only: leave the widened audit_log_action_check in place.
--
-- RLS: no new table. Columns are on workflow_transitions, whose ADR-007 tenant policies
-- cover every column. service_permitted_cleared_by holds a user id and is redacted by
-- user-erasure.ts (USER_REFERENCE_COLUMNS_HANDLED).
--
-- Locking:
--   - workflow_transitions is configuration (a few rows per workflow, not in LARGE_TABLES).
--     ADD COLUMN (nullable, no default) is catalogue-only.
--   - admin_audit_log is in LARGE_TABLES. DROP CONSTRAINT and ADD CONSTRAINT ... NOT VALID
--     take ACCESS EXCLUSIVE, and VALIDATE CONSTRAINT scans existing rows inside the migration
--     transaction. lock_timeout = '5s' bounds the wait; deploy at a quiet time.

SET LOCAL lock_timeout = '5s';

ALTER TABLE workflow_transitions
  ADD COLUMN IF NOT EXISTS outcome text,
  ADD COLUMN IF NOT EXISTS service_permitted_cleared_at timestamptz,
  ADD COLUMN IF NOT EXISTS service_permitted_cleared_by text;

ALTER TABLE workflow_transitions
  ADD CONSTRAINT workflow_transitions_outcome_check CHECK (
    outcome IS NULL OR outcome IN ('approved', 'returned', 'rejected', 'cancelled', 'completed')
  );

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
        'entity_field.removed', 'pack.applied',
        'workflow.transition_service_permitted_updated',
        'pack.owner_reassigned',
        'data_register.entry_written', 'data_register.entry_retired',
        'workflow.transition_outcome_updated'
    ])
) NOT VALID;

ALTER TABLE admin_audit_log VALIDATE CONSTRAINT audit_log_action_check;

SET LOCAL lock_timeout = DEFAULT;
