-- analytics: excluded (copied_fields is workflow integration configuration, no business data)
--
-- ============================================================
-- Migration: 0198_workflows_copied_fields
-- Integration contract T4 (docs/specs/integration-contract.md D2, R3, V2):
-- declares which entity_fields keys are source-owned copied fields on a workflow.
-- Copied fields are writable only by the owning source service and read-only to
-- OpenWind users, internal API routes, and automation actions.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
--   ALTER TABLE workflows
--     DROP COLUMN IF EXISTS copied_fields;
--
-- RLS: no new table. workflows is already covered by ADR-007 RLS policies.
-- No user id column; GDPR erasure needs no change.
--
-- Locking: workflows is a small configuration table. Adding a NOT NULL column with
-- a constant default ('{}') is metadata-only in Postgres 11+.
-- DROP CONSTRAINT and ADD CONSTRAINT ... NOT VALID take ACCESS EXCLUSIVE on admin_audit_log, and
-- because the runner applies every pending file in one transaction, VALIDATE CONSTRAINT then scans
-- the existing rows while that lock is still held. Deploy at a quiet time (same as 0191).

SET LOCAL lock_timeout = '5s';

ALTER TABLE workflows
  ADD COLUMN IF NOT EXISTS copied_fields text[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN workflows.copied_fields IS
  'Declared list of entity_fields names that are copied from and owned by the source system (read-only in OpenWind, integration contract D2/R3/V2).';

-- Extend admin_audit_log's action CHECK for Phase 1 audit actions (same pattern as 0191).
-- admin_audit_log is append-only; leave widened CHECK in place on rollback.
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
        'workflow.transition_outcome_updated',
        'workflow.copied_fields_updated', 'source.updated', 'source.revision_reset'
    ])
) NOT VALID;

ALTER TABLE admin_audit_log VALIDATE CONSTRAINT audit_log_action_check;

SET LOCAL lock_timeout = DEFAULT;
