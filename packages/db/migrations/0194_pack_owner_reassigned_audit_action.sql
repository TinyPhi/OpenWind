-- ============================================================
-- Migration: 0194_pack_owner_reassigned_audit_action
-- #1540 -- ADR-022 Amendment 2: allow action = 'pack.owner_reassigned'
-- on admin_audit_log and platform_admin_audit_log
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- -- Only while no action = 'pack.owner_reassigned' row exists. Once one does, keep the CHECK
-- -- widened: narrowing it would fail on those rows, and audit rows are never deleted.
-- -- Restore the 0186_tenant_pack_versions definitions if rolling back before any write.
--
-- Additive CHECK widening only: no table rewrite, no new column, no RLS change,
-- and no new GRANTs to platform_admin_role.
--
-- Locking: the migration runner (drizzle) applies every pending file in ONE transaction.
-- DROP CONSTRAINT and ADD CONSTRAINT ... NOT VALID take ACCESS EXCLUSIVE on
-- platform_admin_audit_log and admin_audit_log until commit; NOT VALID + VALIDATE is kept
-- so the file remains correct if run standalone. Deploy at a quiet time.
--
-- SET LOCAL lock_timeout = '5s' bounds the wait to acquire the lock, and is reset to
-- DEFAULT at the end of this file so it does not leak to later migrations in the same run.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "platform_admin_audit_log"
  DROP CONSTRAINT IF EXISTS "platform_admin_audit_log_action_check";
ALTER TABLE "platform_admin_audit_log"
  ADD CONSTRAINT "platform_admin_audit_log_action_check" CHECK (
    action IN (
      'sandbox.created', 'sandbox.reset', 'sandbox.deleted',
      'sandbox.trial_changed', 'sandbox.trial_ended',
      'sandbox.branding_changed', 'pack.applied',
      'pack.owner_reassigned'
    )
  ) NOT VALID;
ALTER TABLE "platform_admin_audit_log"
  VALIDATE CONSTRAINT "platform_admin_audit_log_action_check";

ALTER TABLE "admin_audit_log"
  DROP CONSTRAINT IF EXISTS "audit_log_action_check";
ALTER TABLE "admin_audit_log"
  ADD CONSTRAINT "audit_log_action_check" CHECK (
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
        'workflow.transition_service_permitted_updated', 'pack.owner_reassigned'
    ])
  ) NOT VALID;
ALTER TABLE "admin_audit_log"
  VALIDATE CONSTRAINT "audit_log_action_check";

SET LOCAL lock_timeout = DEFAULT;
