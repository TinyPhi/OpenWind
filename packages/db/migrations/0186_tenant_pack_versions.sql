-- ============================================================
-- Migration: 0186_tenant_pack_versions
-- #1474 -- ADR-022 Amendment 2 (solution packs applied to real tenants)
-- ============================================================
--
-- analytics: excluded (operational bookkeeping, no business data)
--
-- DOWN MIGRATION (rollback):
-- DROP POLICY IF EXISTS "tenant_write" ON "tenant_pack_versions";
-- DROP POLICY IF EXISTS "tenant_read" ON "tenant_pack_versions";
-- ALTER TABLE "tenant_pack_versions" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "tenant_pack_versions" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "tenant_pack_versions";
-- DELETE FROM platform_admin_audit_log WHERE action = 'pack.applied';
-- ALTER TABLE platform_admin_audit_log DROP CONSTRAINT IF EXISTS platform_admin_audit_log_action_check;
-- ALTER TABLE platform_admin_audit_log ADD CONSTRAINT platform_admin_audit_log_action_check CHECK (
--   action IN (
--     'sandbox.created', 'sandbox.reset', 'sandbox.deleted',
--     'sandbox.trial_changed', 'sandbox.trial_ended',
--     'sandbox.branding_changed'
--   )
-- );
-- ALTER TABLE platform_admin_audit_log DROP COLUMN IF EXISTS metadata;
-- NOTE: admin_audit_log is append-only for app_user, so this DELETE requires the DB owner.
-- DELETE FROM admin_audit_log WHERE action = 'pack.applied';
-- ALTER TABLE admin_audit_log DROP CONSTRAINT IF EXISTS audit_log_action_check;
-- ALTER TABLE admin_audit_log ADD CONSTRAINT audit_log_action_check CHECK (
--   action = ANY (ARRAY[
--     'created', 'updated', 'deleted', 'transitioned', 'restored', 'purge.completed',
--     'purge.failed', 'tag.resolved_existing_access', 'tag.auto_granted',
--     'tag.access_request_created', 'tag.fallback', 'tag.resolution_failed',
--     'tag.misuse_rate_capped', 'attachment.quarantined', 'attachment.scan_failed',
--     'transition.executed', 'transition.access_denied', 'comment.created',
--     'comment.access_denied', 'child.created', 'child.access_denied', 'attachment.referenced',
--     'attachment.reference_denied', 'ticket.viewed', 'ticket.view_denied', 'ticket.listed',
--     'workflow.listed', 'workflow_fields.listed', 'attachment.downloaded',
--     'attachment.download_denied', 'oncall.auto_assigned', 'oncall.no_schedule',
--     'oncall.skipped_explicit_assignee', 'label.assigned', 'label.removed',
--     'notification.dispatched', 'notification.channel_failed', 'schedule.ticket_created',
--     'schedule.execution_failed', 'schedule.execution_skipped', 'schedule.rule_paused',
--     'schedule.rule_resumed', 'schedule.rule_archived', 'reporting.query_executed',
--     'reporting.exported', 'reporting.guest_token_issued', 'reporting.guest_token_denied',
--     'export.requested', 'export.completed', 'export.failed', 'export.downloaded',
--     'export.download_denied', 'org_directory.sync_completed', 'org_directory.sync_failed',
--     'sandbox.provisioning_completed', 'sandbox.provisioning_failed', 'sandbox.reset_completed',
--     'sandbox.reset_failed', 'sandbox.delete_completed', 'sandbox.delete_failed',
--     'access.granted', 'access.updated', 'access.revoked', 'workflow.admins_updated',
--     'workflow.transition_roles_updated', 'workflow.transition_conditions_updated',
--     'workflow.state_overridden', 'workflow.override_policy_updated',
--     'superset_erasure.completed', 'superset_erasure.failed', 'superset_erasure.breached',
--     'superset_erasure.not_owed', 'workflow.state_added', 'workflow.state_updated',
--     'workflow.state_removed', 'workflow.sla_hours_updated', 'workflow.transition_added',
--     'workflow.transition_removed', 'entity_field.added', 'entity_field.updated',
--     'entity_field.removed'
--   ])
-- );
--
-- tenant_pack_versions: tracks which solution pack version was applied to a tenant and stores
-- a deterministic SHA-256 content-hash map (`row_hashes`) of pack-owned configuration rows so
-- upgrades can detect tenant edits even when edited within the same second.
-- NO grants to platform_admin_role: this table is tenant-scoped operational bookkeeping.
--
-- Numbered 0186 because 0185 is reserved for #1473.

CREATE TABLE "tenant_pack_versions" (
  "tenant_id"       uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "pack_id"         text        NOT NULL,
  "applied_version" integer     NOT NULL,
  "applied_at"      timestamptz NOT NULL DEFAULT now(),
  "applied_by"      text,
  "row_hashes"      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  "last_error"      text,
  PRIMARY KEY ("tenant_id", "pack_id"),
  CONSTRAINT "tenant_pack_versions_pack_id_format"
    CHECK ("pack_id" ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  CONSTRAINT "tenant_pack_versions_last_error_length"
    CHECK ("last_error" IS NULL OR char_length("last_error") <= 200)
);

ALTER TABLE "tenant_pack_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_pack_versions" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "tenant_pack_versions"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "tenant_pack_versions"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_pack_versions TO app_user';
  END IF;
END
$$;

-- Preserve existing platform_admin_role GRANTs (SELECT only, no privilege widening).
ALTER TABLE platform_admin_audit_log ADD COLUMN IF NOT EXISTS metadata jsonb;

ALTER TABLE platform_admin_audit_log
  DROP CONSTRAINT IF EXISTS platform_admin_audit_log_action_check;
ALTER TABLE platform_admin_audit_log
  ADD CONSTRAINT platform_admin_audit_log_action_check CHECK (
    action IN (
      'sandbox.created', 'sandbox.reset', 'sandbox.deleted',
      'sandbox.trial_changed', 'sandbox.trial_ended',
      'sandbox.branding_changed', 'pack.applied'
    )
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
        'entity_field.removed', 'pack.applied'
    ])
);
