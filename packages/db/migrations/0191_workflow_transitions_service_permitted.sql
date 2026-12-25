-- ============================================================
-- Migration: 0191_workflow_transitions_service_permitted
-- Integration contract T20 (docs/specs/integration-contract.md D9, R17, V6):
-- a transition a service key may make is marked service_permitted, off by default.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- ALTER TABLE "workflow_transitions" DROP COLUMN IF EXISTS "service_permitted";
-- admin_audit_log is append-only: leave the widened audit_log_action_check in place, because
-- narrowing it would fail on any workflow.transition_service_permitted_updated row already written.
-- Rolling back also needs the service-key transition gate of #1524 put back, or a service
-- key holding entity:ticket:transition could make any transition its roles allow.
--
-- No new table, so no RLS, analytics or erasure change: the column is on an existing
-- tenant-scoped table whose policies cover every column, and it holds no user id.
--
-- It also widens admin_audit_log's action CHECK with workflow.transition_service_permitted_updated
-- (R17: setting the flag is in the workflow's audit history), the list as 0186 left it plus one.
--
-- Locking: ADD COLUMN with a constant default takes ACCESS EXCLUSIVE on workflow_transitions
-- for a catalogue update only (no table rewrite, no row scan since Postgres 11). The table holds
-- workflow configuration, a few rows per workflow, and is not in LARGE_TABLES. The lock is held
-- until the migration run commits; lock_timeout bounds the wait to take it.
-- DROP CONSTRAINT and ADD CONSTRAINT ... NOT VALID take ACCESS EXCLUSIVE on admin_audit_log, and
-- because the runner applies every pending file in one transaction, VALIDATE CONSTRAINT then scans
-- the existing rows while that lock is still held: audit reads and writes wait for the scan, as with
-- 0189. Deploy at a quiet time. NOT VALID + VALIDATE keeps the file correct if it runs on its own.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "workflow_transitions"
  ADD COLUMN IF NOT EXISTS "service_permitted" boolean DEFAULT false NOT NULL;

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
        'workflow.transition_service_permitted_updated'
    ])
) NOT VALID;

ALTER TABLE admin_audit_log VALIDATE CONSTRAINT audit_log_action_check;

SET LOCAL lock_timeout = DEFAULT;
