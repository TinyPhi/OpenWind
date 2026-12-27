-- ============================================================
-- Migration: 0193_outbound_data_register
-- Integration contract T21 (#1599, docs/specs/outbound-personal-data-register.md):
-- per-tenant outbound personal-data register entries and notice markers.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- DROP POLICY IF EXISTS "tenant_write" ON "outbound_data_register_notices";
-- DROP POLICY IF EXISTS "tenant_read" ON "outbound_data_register_notices";
-- ALTER TABLE "outbound_data_register_notices" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "outbound_data_register_notices" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "outbound_data_register_notices";
-- DROP TRIGGER IF EXISTS "outbound_data_register_entries_guard" ON "outbound_data_register_entries";
-- DROP FUNCTION IF EXISTS "outbound_data_register_entries_guard"();
-- DROP POLICY IF EXISTS "tenant_write" ON "outbound_data_register_entries";
-- DROP POLICY IF EXISTS "tenant_read" ON "outbound_data_register_entries";
-- ALTER TABLE "outbound_data_register_entries" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "outbound_data_register_entries" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "outbound_data_register_entries";
-- ALTER TABLE "connector_credentials" DROP CONSTRAINT IF EXISTS "connector_credentials_tenant_id_id_unique";
-- NOTE: admin_audit_log is append-only; leave widened audit_log_action_check in place on rollback.
--
-- Locking:
--   - connector_credentials is a small per-tenant install table (not in LARGE_TABLES);
--     adding UNIQUE (tenant_id, id) is brief and guarded by lock_timeout.
--   - outbound_data_register_entries and outbound_data_register_notices are new empty tables.
--   - admin_audit_log DROP/ADD CONSTRAINT ... NOT VALID + VALIDATE CONSTRAINT takes ACCESS
--     EXCLUSIVE for the scan; guarded by SET LOCAL lock_timeout = '5s' (same pattern as 0191).
--
-- analytics: excluded (compliance record of outbound flows; holds admin user ids; not a reporting source)

SET LOCAL lock_timeout = '5s';

-- Composite unique constraint needed so outbound_data_register_entries can hold a
-- tenant-scoped composite FK (tenant_id, connector_installation_id) -> connector_credentials.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'connector_credentials_tenant_id_id_unique'
      AND conrelid = 'connector_credentials'::regclass
  ) THEN
    ALTER TABLE "connector_credentials"
      ADD CONSTRAINT "connector_credentials_tenant_id_id_unique"
      UNIQUE ("tenant_id", "id");
  END IF;
END
$$;

-- ── 1. outbound_data_register_entries ─────────────────────────────────────────
-- analytics: excluded (compliance record of outbound flows; holds admin user ids; not a reporting source)
CREATE TABLE "outbound_data_register_entries" (
  "id"                        uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"                 uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "flow_kind"                 text        NOT NULL,
  "flow_id"                   uuid        NOT NULL,
  -- event_subscription_id is added later by the event-subscriptions build (#1237, contract T7).
  "connector_installation_id" uuid,
  "registered_service_id"     uuid,
  "recipient_name"            text        NOT NULL,
  "recipient_hosts"           text[]      NOT NULL,
  "categories"                text[]      NOT NULL,
  "data_subjects"             text[]      NOT NULL,
  "purpose"                   text        NOT NULL,
  "receiver_keeps_copy"       boolean     NOT NULL DEFAULT true,
  "legal_basis"               text,
  "legal_basis_note"          text,
  "transfer_country"          text,
  "transfer_safeguard"        text,
  "admin_note"                text,
  "status"                    text        NOT NULL DEFAULT 'active',
  "supersedes_id"             uuid,
  "created_by"                text        NOT NULL,
  "created_by_kind"           text        NOT NULL,
  "created_at"                timestamptz NOT NULL DEFAULT now(),
  "retired_by"                text,
  "retired_by_kind"           text,
  "retired_at"                timestamptz,
  "retire_reason"             text,
  CONSTRAINT "outbound_data_register_tenant_id_id_unique"
    UNIQUE ("tenant_id", "id"),
  CONSTRAINT "outbound_data_register_flow_kind_check"
    CHECK ("flow_kind" IN ('event_subscription', 'connector')),
  CONSTRAINT "outbound_data_register_recipient_name_check"
    CHECK (char_length(btrim("recipient_name")) > 0 AND char_length("recipient_name") <= 200),
  CONSTRAINT "outbound_data_register_recipient_hosts_nonempty"
    CHECK (cardinality("recipient_hosts") > 0),
  CONSTRAINT "outbound_data_register_categories_nonempty"
    CHECK (cardinality("categories") > 0),
  CONSTRAINT "outbound_data_register_data_subjects_nonempty"
    CHECK (cardinality("data_subjects") > 0),
  CONSTRAINT "outbound_data_register_purpose_check"
    CHECK (char_length(btrim("purpose")) > 0 AND char_length("purpose") <= 1000),
  CONSTRAINT "outbound_data_register_legal_basis_check"
    CHECK (
      "legal_basis" IS NULL
      OR "legal_basis" IN ('6(1)(a)', '6(1)(b)', '6(1)(c)', '6(1)(d)', '6(1)(e)', '6(1)(f)')
    ),
  CONSTRAINT "outbound_data_register_legal_basis_note_length"
    CHECK ("legal_basis_note" IS NULL OR char_length("legal_basis_note") <= 500),
  CONSTRAINT "outbound_data_register_transfer_country_length"
    CHECK ("transfer_country" IS NULL OR char_length("transfer_country") <= 200),
  CONSTRAINT "outbound_data_register_transfer_safeguard_length"
    CHECK ("transfer_safeguard" IS NULL OR char_length("transfer_safeguard") <= 200),
  CONSTRAINT "outbound_data_register_admin_note_length"
    CHECK ("admin_note" IS NULL OR char_length("admin_note") <= 1000),
  CONSTRAINT "outbound_data_register_status_check"
    CHECK ("status" IN ('active', 'retired')),
  CONSTRAINT "outbound_data_register_created_by_kind_check"
    CHECK ("created_by_kind" IN ('user', 'service')),
  CONSTRAINT "outbound_data_register_retired_by_kind_check"
    CHECK ("retired_by_kind" IS NULL OR "retired_by_kind" IN ('user', 'service')),
  CONSTRAINT "outbound_data_register_retire_reason_check"
    CHECK (
      "retire_reason" IS NULL
      OR "retire_reason" IN ('superseded', 'flow_deleted', 'no_personal_data')
    ),
  CONSTRAINT "outbound_data_register_retire_all_or_nothing"
    CHECK (
      (
        "status" = 'active'
        AND "retired_by" IS NULL
        AND "retired_by_kind" IS NULL
        AND "retired_at" IS NULL
        AND "retire_reason" IS NULL
      )
      OR (
        "status" = 'retired'
        AND "retired_by" IS NOT NULL
        AND "retired_by_kind" IS NOT NULL
        AND "retired_at" IS NOT NULL
        AND "retire_reason" IS NOT NULL
      )
    ),
  CONSTRAINT "outbound_data_register_connector_fk"
    FOREIGN KEY ("tenant_id", "connector_installation_id")
    REFERENCES "connector_credentials"("tenant_id", "id")
    ON DELETE SET NULL ("connector_installation_id"),
  CONSTRAINT "outbound_data_register_service_fk"
    FOREIGN KEY ("tenant_id", "registered_service_id")
    REFERENCES "registered_services"("tenant_id", "id")
    ON DELETE SET NULL ("registered_service_id"),
  CONSTRAINT "outbound_data_register_supersedes_fk"
    FOREIGN KEY ("tenant_id", "supersedes_id")
    REFERENCES "outbound_data_register_entries"("tenant_id", "id")
);

CREATE UNIQUE INDEX "outbound_data_register_one_active"
  ON "outbound_data_register_entries" ("tenant_id", "flow_kind", "flow_id")
  WHERE "status" = 'active';

CREATE INDEX "outbound_data_register_tenant_idx"
  ON "outbound_data_register_entries" ("tenant_id");

CREATE INDEX "outbound_data_register_tenant_list_idx"
  ON "outbound_data_register_entries" ("tenant_id", "status", "flow_kind", "created_at" DESC);

CREATE INDEX "outbound_data_register_supersedes_idx"
  ON "outbound_data_register_entries" ("tenant_id", "supersedes_id")
  WHERE "supersedes_id" IS NOT NULL;

ALTER TABLE "outbound_data_register_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "outbound_data_register_entries" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "outbound_data_register_entries"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "outbound_data_register_entries"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- Identity and retired-row immutability guard (copied from workflow_events_identity_guard, 0147).
-- Must match REDACTED in apps/api/src/services/user-erasure.ts.
CREATE OR REPLACE FUNCTION "outbound_data_register_entries_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- 1. created_by may only transition from a non-null 'user'-kind value to '[REDACTED]'.
  IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    IF NOT (
      OLD.created_by_kind = 'user'
      AND OLD.created_by IS NOT NULL
      AND NEW.created_by = '[REDACTED]'
    ) THEN
      RAISE EXCEPTION 'outbound_data_register_entries.created_by may only be redacted for user actors'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- 2. On an already-retired row, refuse every change except FK ON DELETE SET NULL
  --    clearing connector_installation_id / registered_service_id, or user-erasure
  --    redacting created_by / retired_by to '[REDACTED]'.
  IF OLD.status = 'retired' THEN
    IF NEW.retired_by IS DISTINCT FROM OLD.retired_by THEN
      IF NOT (
        OLD.retired_by_kind = 'user'
        AND OLD.retired_by IS NOT NULL
        AND NEW.retired_by = '[REDACTED]'
      ) THEN
        RAISE EXCEPTION 'outbound_data_register_entries.retired_by may only be redacted for user actors'
          USING ERRCODE = '42501';
      END IF;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.flow_kind IS DISTINCT FROM OLD.flow_kind
       OR NEW.flow_id IS DISTINCT FROM OLD.flow_id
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
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id
       OR NEW.created_by_kind IS DISTINCT FROM OLD.created_by_kind
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.retired_by_kind IS DISTINCT FROM OLD.retired_by_kind
       OR NEW.retired_at IS DISTINCT FROM OLD.retired_at
       OR NEW.retire_reason IS DISTINCT FROM OLD.retire_reason
       OR (NEW.connector_installation_id IS DISTINCT FROM OLD.connector_installation_id AND NEW.connector_installation_id IS NOT NULL)
       OR (NEW.registered_service_id IS DISTINCT FROM OLD.registered_service_id AND NEW.registered_service_id IS NOT NULL)
    THEN
      RAISE EXCEPTION 'retired outbound_data_register_entries rows are immutable except for FK clearing and user erasure redaction'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "outbound_data_register_entries_guard" ON "outbound_data_register_entries";
CREATE TRIGGER "outbound_data_register_entries_guard"
  BEFORE UPDATE ON "outbound_data_register_entries"
  FOR EACH ROW EXECUTE FUNCTION "outbound_data_register_entries_guard"();

-- ── 2. outbound_data_register_notices ─────────────────────────────────────────
-- analytics: excluded (notice markers for the register; no reporting use)
CREATE TABLE "outbound_data_register_notices" (
  "id"          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"   uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "flow_kind"   text        NOT NULL,
  "flow_id"     uuid        NOT NULL,
  "category"    text        NOT NULL,
  "notified_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "outbound_data_register_notices_flow_kind_check"
    CHECK ("flow_kind" IN ('event_subscription', 'connector')),
  CONSTRAINT "outbound_data_register_notices_unique"
    UNIQUE ("tenant_id", "flow_kind", "flow_id", "category")
);

CREATE INDEX "outbound_data_register_notices_tenant_idx"
  ON "outbound_data_register_notices" ("tenant_id");

ALTER TABLE "outbound_data_register_notices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "outbound_data_register_notices" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "outbound_data_register_notices"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "outbound_data_register_notices"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- ── 3. Grants (no DELETE for app_user on entries; purge uses tenant_purge_role)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT SELECT, INSERT ON outbound_data_register_entries TO app_user';
    EXECUTE 'GRANT UPDATE (status, retired_by, retired_by_kind, retired_at, retire_reason, created_by) ON outbound_data_register_entries TO app_user';
    EXECUTE 'GRANT SELECT, INSERT, DELETE ON outbound_data_register_notices TO app_user';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tenant_purge_role') THEN
    EXECUTE 'GRANT SELECT, DELETE ON outbound_data_register_entries TO tenant_purge_role';
    EXECUTE 'GRANT SELECT, DELETE ON outbound_data_register_notices TO tenant_purge_role';
  END IF;
END
$$;

-- ── 4. Extend admin_audit_log action CHECK ───────────────────────────────────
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
