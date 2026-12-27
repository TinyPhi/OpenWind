-- analytics: excluded (compliance record of outbound flows; holds admin user ids; not a reporting source)
--
-- ============================================================
-- Migration: 0193_outbound_data_register
-- Integration contract T21 (#1599, docs/specs/outbound-personal-data-register.md):
-- per-tenant outbound personal-data register and "new data available" notice markers.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
--   DROP TABLE IF EXISTS outbound_data_register_notices;
--   DROP TRIGGER IF EXISTS outbound_data_register_entries_guard_trg ON outbound_data_register_entries;
--   DROP FUNCTION IF EXISTS outbound_data_register_entries_guard();
--   DROP TABLE IF EXISTS outbound_data_register_entries;
--   ALTER TABLE connector_credentials DROP CONSTRAINT IF EXISTS connector_credentials_tenant_id_id_unique;
--   admin_audit_log is append-only: leave the widened audit_log_action_check in place.
--
-- Notes:
--   - event_subscription_id column and FK are added by the event-subscriptions build (#1237),
--     which creates the event_subscriptions table.
--   - app_user has NO DELETE on outbound_data_register_entries and column-scoped UPDATE only on
--     (status, retired_by, retired_by_kind, retired_at, retire_reason, created_by). Tenant purge
--     deletes entries inside withTenantPurgeContext (tenant_purge_role).
--   - The trigger outbound_data_register_entries_guard copies the pattern from
--     workflow_events_identity_guard (0147): created_by / retired_by may change on a written row
--     only from a non-null user-kind value to '[REDACTED]', and retired rows may change only via
--     that redaction or the FK's ON DELETE SET NULL (connector_installation_id).
--
-- Locking:
--   - admin_audit_log is in LARGE_TABLES. DROP CONSTRAINT and ADD CONSTRAINT ... NOT VALID take
--     ACCESS EXCLUSIVE on admin_audit_log, and VALIDATE CONSTRAINT scans existing rows inside the
--     migration transaction. lock_timeout = '5s' bounds the wait; deploy at a quiet time.
--   - connector_credentials is small (one row per tenant+connector installation). Adding UNIQUE
--     (tenant_id, id) is brief.
--   - outbound_data_register_entries and outbound_data_register_notices are brand-new tables.

SET LOCAL lock_timeout = '5s';

-- ── 1. Composite unique on connector_credentials for composite FK ───────────
ALTER TABLE connector_credentials
  ADD CONSTRAINT connector_credentials_tenant_id_id_unique UNIQUE (tenant_id, id);

-- ── 2. outbound_data_register_entries ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS outbound_data_register_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  flow_kind text NOT NULL,
  flow_id uuid NOT NULL,
  connector_installation_id uuid,
  registered_service_id uuid,
  recipient_name text NOT NULL,
  recipient_hosts text[] NOT NULL,
  categories text[] NOT NULL,
  data_subjects text[] NOT NULL,
  purpose text NOT NULL,
  receiver_keeps_copy boolean NOT NULL DEFAULT true,
  legal_basis text,
  legal_basis_note text,
  transfer_country text,
  transfer_safeguard text,
  admin_note text,
  status text NOT NULL DEFAULT 'active',
  supersedes_id uuid,
  created_by text NOT NULL,
  created_by_kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_by text,
  retired_by_kind text,
  retired_at timestamptz,
  retire_reason text,
  CONSTRAINT outbound_data_register_entries_tenant_id_id_unique UNIQUE (tenant_id, id),
  CONSTRAINT outbound_data_register_entries_flow_kind_check CHECK (
    flow_kind IN ('event_subscription', 'connector')
  ),
  CONSTRAINT outbound_data_register_entries_connector_fk_kind_check CHECK (
    flow_kind = 'connector' OR connector_installation_id IS NULL
  ),
  CONSTRAINT outbound_data_register_entries_hosts_nonempty_check CHECK (
    cardinality(recipient_hosts) >= 1
  ),
  CONSTRAINT outbound_data_register_entries_categories_nonempty_check CHECK (
    cardinality(categories) >= 1
  ),
  CONSTRAINT outbound_data_register_entries_subjects_nonempty_check CHECK (
    cardinality(data_subjects) >= 1
  ),
  CONSTRAINT outbound_data_register_entries_legal_basis_check CHECK (
    legal_basis IS NULL OR legal_basis IN (
      'consent',
      'contract',
      'legal_obligation',
      'vital_interests',
      'public_task',
      'legitimate_interests'
    )
  ),
  CONSTRAINT outbound_data_register_entries_legal_basis_note_len_check CHECK (
    legal_basis_note IS NULL OR char_length(legal_basis_note) <= 500
  ),
  CONSTRAINT outbound_data_register_entries_transfer_country_len_check CHECK (
    transfer_country IS NULL OR char_length(transfer_country) <= 200
  ),
  CONSTRAINT outbound_data_register_entries_transfer_safeguard_len_check CHECK (
    transfer_safeguard IS NULL OR char_length(transfer_safeguard) <= 200
  ),
  CONSTRAINT outbound_data_register_entries_admin_note_len_check CHECK (
    admin_note IS NULL OR char_length(admin_note) <= 1000
  ),
  CONSTRAINT outbound_data_register_entries_status_check CHECK (
    status IN ('active', 'retired')
  ),
  CONSTRAINT outbound_data_register_entries_created_by_kind_check CHECK (
    created_by_kind IN ('user', 'service')
  ),
  CONSTRAINT outbound_data_register_entries_retired_by_kind_check CHECK (
    retired_by_kind IS NULL OR retired_by_kind IN ('user', 'service')
  ),
  CONSTRAINT outbound_data_register_entries_retire_reason_check CHECK (
    retire_reason IS NULL OR retire_reason IN ('superseded', 'flow_deleted', 'no_personal_data')
  ),
  CONSTRAINT outbound_data_register_entries_retire_consistency_check CHECK (
    (
      status = 'active'
      AND retired_by IS NULL
      AND retired_by_kind IS NULL
      AND retired_at IS NULL
      AND retire_reason IS NULL
    )
    OR (
      status = 'retired'
      AND retired_by IS NOT NULL
      AND retired_by_kind IS NOT NULL
      AND retired_at IS NOT NULL
      AND retire_reason IS NOT NULL
    )
  ),
  CONSTRAINT outbound_data_register_entries_connector_fk
    FOREIGN KEY (tenant_id, connector_installation_id)
    REFERENCES connector_credentials (tenant_id, id)
    ON DELETE SET NULL (connector_installation_id),
  CONSTRAINT outbound_data_register_entries_service_fk
    FOREIGN KEY (tenant_id, registered_service_id)
    REFERENCES registered_services (tenant_id, id),
  CONSTRAINT outbound_data_register_entries_supersedes_fk
    FOREIGN KEY (tenant_id, supersedes_id)
    REFERENCES outbound_data_register_entries (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS outbound_data_register_entries_tenant_idx
  ON outbound_data_register_entries (tenant_id);
CREATE INDEX IF NOT EXISTS outbound_data_register_entries_tenant_flow_idx
  ON outbound_data_register_entries (tenant_id, flow_kind, flow_id);
CREATE UNIQUE INDEX IF NOT EXISTS outbound_data_register_one_active
  ON outbound_data_register_entries (tenant_id, flow_kind, flow_id)
  WHERE status = 'active';

ALTER TABLE outbound_data_register_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_data_register_entries FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_read ON outbound_data_register_entries;
CREATE POLICY tenant_read ON outbound_data_register_entries
  FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_write ON outbound_data_register_entries;
CREATE POLICY tenant_write ON outbound_data_register_entries
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

REVOKE ALL ON outbound_data_register_entries FROM app_user;
GRANT SELECT, INSERT ON outbound_data_register_entries TO app_user;
GRANT UPDATE (status, retired_by, retired_by_kind, retired_at, retire_reason, created_by)
  ON outbound_data_register_entries TO app_user;
GRANT SELECT, DELETE ON outbound_data_register_entries TO tenant_purge_role;

-- Must match REDACTED in apps/api/src/services/user-erasure.ts.
CREATE OR REPLACE FUNCTION outbound_data_register_entries_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Any column that must never change after INSERT.
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.flow_kind IS DISTINCT FROM OLD.flow_kind
     OR NEW.flow_id IS DISTINCT FROM OLD.flow_id
     OR NEW.registered_service_id IS DISTINCT FROM OLD.registered_service_id
     OR NEW.recipient_name IS DISTINCT FROM OLD.recipient_name
     OR NEW.recipient_hosts IS DISTINCT FROM OLD.recipient_hosts
     OR NEW.categories IS DISTINCT FROM OLD.categories
     OR NEW.data_subjects IS DISTINCT FROM OLD.data_subjects
     OR NEW.purpose IS DISTINCT FROM OLD.purpose
     OR NEW.receiver_keeps_copy IS DISTINCT FROM OLD.receiver_keeps_copy
     OR NEW.legal_basis IS DISTINCT FROM OLD.legal_basis
     OR NEW.legal_basis_note IS DISTINCT FROM OLD.legal_basis_note
     OR NEW.transfer_country IS DISTINCT FROM OLD.transfer_country
     OR NEW.transfer_safeguard IS DISTINCT FROM OLD.transfer_safeguard
     OR NEW.admin_note IS DISTINCT FROM OLD.admin_note
     OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id
     OR NEW.created_by_kind IS DISTINCT FROM OLD.created_by_kind
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'outbound_data_register_entries rows are immutable' USING ERRCODE = '42501';
  END IF;

  -- FK ON DELETE SET NULL (connector_installation_id) may only clear it to NULL.
  IF NEW.connector_installation_id IS DISTINCT FROM OLD.connector_installation_id
     AND NEW.connector_installation_id IS NOT NULL THEN
    RAISE EXCEPTION 'outbound_data_register_entries.connector_installation_id may only be cleared to NULL'
      USING ERRCODE = '42501';
  END IF;

  -- Identity guard: created_by may only change from a user-kind value to '[REDACTED]'.
  IF NEW.created_by IS DISTINCT FROM OLD.created_by
     AND (
       OLD.created_by_kind IS DISTINCT FROM 'user'
       OR OLD.created_by IS NULL
       OR NEW.created_by IS DISTINCT FROM '[REDACTED]'
     ) THEN
    RAISE EXCEPTION 'outbound_data_register_entries.created_by may only be redacted'
      USING ERRCODE = '42501';
  END IF;

  -- Identity guard: once retired_by is set, it may only change from a user-kind value to '[REDACTED]'.
  IF OLD.retired_by IS NOT NULL
     AND NEW.retired_by IS DISTINCT FROM OLD.retired_by
     AND (
       OLD.retired_by_kind IS DISTINCT FROM 'user'
       OR NEW.retired_by IS DISTINCT FROM '[REDACTED]'
     ) THEN
    RAISE EXCEPTION 'outbound_data_register_entries.retired_by may only be redacted'
      USING ERRCODE = '42501';
  END IF;

  -- Retired-row guard: status, retired_by_kind, retired_at and retire_reason cannot change once retired.
  IF OLD.status = 'retired' AND (
       NEW.status IS DISTINCT FROM OLD.status
       OR NEW.retired_by_kind IS DISTINCT FROM OLD.retired_by_kind
       OR NEW.retired_at IS DISTINCT FROM OLD.retired_at
       OR NEW.retire_reason IS DISTINCT FROM OLD.retire_reason
     ) THEN
    RAISE EXCEPTION 'retired outbound_data_register_entries rows are immutable'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS outbound_data_register_entries_guard_trg ON outbound_data_register_entries;
CREATE TRIGGER outbound_data_register_entries_guard_trg
  BEFORE UPDATE ON outbound_data_register_entries
  FOR EACH ROW
  EXECUTE FUNCTION outbound_data_register_entries_guard();

-- ── 3. outbound_data_register_notices ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS outbound_data_register_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  flow_kind text NOT NULL,
  flow_id uuid NOT NULL,
  category text NOT NULL,
  notified_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outbound_data_register_notices_flow_kind_check CHECK (
    flow_kind IN ('event_subscription', 'connector')
  )
);

CREATE INDEX IF NOT EXISTS outbound_data_register_notices_tenant_idx
  ON outbound_data_register_notices (tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS outbound_data_register_notices_unique
  ON outbound_data_register_notices (tenant_id, flow_kind, flow_id, category);

ALTER TABLE outbound_data_register_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_data_register_notices FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_read ON outbound_data_register_notices;
CREATE POLICY tenant_read ON outbound_data_register_notices
  FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_write ON outbound_data_register_notices;
CREATE POLICY tenant_write ON outbound_data_register_notices
  FOR ALL
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

REVOKE ALL ON outbound_data_register_notices FROM app_user;
GRANT SELECT, INSERT, DELETE ON outbound_data_register_notices TO app_user;

-- ── 4. admin_audit_log action check ─────────────────────────────────────────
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
        'data_register.entry_written', 'data_register.entry_retired'
    ])
) NOT VALID;

ALTER TABLE admin_audit_log VALIDATE CONSTRAINT audit_log_action_check;

SET LOCAL lock_timeout = DEFAULT;
