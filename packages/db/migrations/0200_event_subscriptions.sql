-- ============================================================
-- Migration: 0200_event_subscriptions
-- Phase 3A (#1237, docs/specs/event-subscriptions.md):
-- event_subscriptions, event_subscription_deliveries,
-- event_subscription_attempts, work_item_event_sequences,
-- outbox_events.subscriptions_fanned_out_at, and
-- outbound_data_register_entries.event_subscription_id.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- DROP TRIGGER IF EXISTS "outbound_data_register_entries_guard" ON "outbound_data_register_entries";
-- -- Note: restore prior outbound_data_register_entries_guard() from 0195 if rolling back.
-- ALTER TABLE "outbound_data_register_entries" DROP CONSTRAINT IF EXISTS "outbound_data_register_subscription_fk";
-- ALTER TABLE "outbound_data_register_entries" DROP COLUMN IF EXISTS "event_subscription_id";
-- DROP INDEX IF EXISTS "outbox_events_subscriptions_unfanned_idx";
-- ALTER TABLE "outbox_events" DROP COLUMN IF EXISTS "subscriptions_fanned_out_at";
-- DROP POLICY IF EXISTS "tenant_write" ON "work_item_event_sequences";
-- DROP POLICY IF EXISTS "tenant_read" ON "work_item_event_sequences";
-- ALTER TABLE "work_item_event_sequences" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "work_item_event_sequences" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "work_item_event_sequences";
-- DROP POLICY IF EXISTS "tenant_write" ON "event_subscription_attempts";
-- DROP POLICY IF EXISTS "tenant_read" ON "event_subscription_attempts";
-- ALTER TABLE "event_subscription_attempts" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "event_subscription_attempts" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "event_subscription_attempts";
-- DROP POLICY IF EXISTS "tenant_write" ON "event_subscription_deliveries";
-- DROP POLICY IF EXISTS "tenant_read" ON "event_subscription_deliveries";
-- ALTER TABLE "event_subscription_deliveries" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "event_subscription_deliveries" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "event_subscription_deliveries";
-- DROP POLICY IF EXISTS "tenant_write" ON "event_subscriptions";
-- DROP POLICY IF EXISTS "tenant_read" ON "event_subscriptions";
-- ALTER TABLE "event_subscriptions" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "event_subscriptions" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "event_subscriptions";
-- NOTE: admin_audit_log is append-only; leave widened audit_log_action_check in place on rollback.
--
-- Locking:
--   - outbox_events (in LARGE_TABLES): ADD COLUMN subscriptions_fanned_out_at (nullable, metadata-only
--     brief ACCESS EXCLUSIVE), backfilled with WHERE subscriptions_fanned_out_at IS NULL, and
--     CREATE INDEX outbox_events_subscriptions_unfanned_idx (partial index on NULL rows, empty
--     immediately after backfill). Guarded by SET LOCAL lock_timeout = '5s'.
--   - admin_audit_log (in LARGE_TABLES): DROP/ADD CONSTRAINT audit_log_action_check NOT VALID +
--     VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE / brief ACCESS EXCLUSIVE, guarded by
--     SET LOCAL lock_timeout = '5s' (same pattern as 0195).
--   - event_subscriptions, event_subscription_deliveries, event_subscription_attempts,
--     work_item_event_sequences are new empty tables.
--   - outbound_data_register_entries is a small compliance table; ADD COLUMN + FK guarded by lock_timeout.

SET LOCAL lock_timeout = '5s';

-- ── 1. event_subscriptions ────────────────────────────────────────────────────
-- analytics: excluded (integration config: endpoint URL and signing-secret ciphertext; not reporting data)
CREATE TABLE "event_subscriptions" (
  "id"                         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"                  uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "registered_service_id"      uuid,
  "url"                        text        NOT NULL,
  "event_types"                text[]      NOT NULL,
  "workflow_ids"               uuid[],
  "contract_version"           integer     NOT NULL DEFAULT 1,
  "secret_ciphertext"          text        NOT NULL,
  "previous_secret_ciphertext" text,
  "previous_secret_expires_at" timestamptz,
  "status"                     text        NOT NULL,
  "status_reason"              text,
  "status_changed_at"          timestamptz,
  "status_changed_by"          text,
  "approved_by"                text,
  "approved_at"                timestamptz,
  "paused_notified_at"         timestamptz,
  "approval_notified_at"       timestamptz,
  "created_by"                 text        NOT NULL,
  "created_at"                 timestamptz NOT NULL DEFAULT now(),
  "updated_at"                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "event_subscriptions_tenant_id_id_unique"
    UNIQUE ("tenant_id", "id"),
  CONSTRAINT "event_subscriptions_url_length_check"
    CHECK (char_length("url") > 0 AND char_length("url") <= 2048),
  CONSTRAINT "event_subscriptions_event_types_nonempty"
    CHECK (cardinality("event_types") > 0),
  CONSTRAINT "event_subscriptions_contract_version_check"
    CHECK ("contract_version" >= 1),
  CONSTRAINT "event_subscriptions_status_check"
    CHECK ("status" IN ('pending_approval', 'active', 'paused', 'disabled')),
  CONSTRAINT "event_subscriptions_service_workflow_null_check"
    CHECK ("registered_service_id" IS NULL OR "workflow_ids" IS NULL),
  CONSTRAINT "event_subscriptions_service_fk"
    FOREIGN KEY ("tenant_id", "registered_service_id")
    REFERENCES "registered_services"("tenant_id", "id")
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX "event_subscriptions_tenant_service_unique"
  ON "event_subscriptions" ("tenant_id", "registered_service_id")
  WHERE "registered_service_id" IS NOT NULL;

CREATE INDEX "event_subscriptions_tenant_idx"
  ON "event_subscriptions" ("tenant_id");

CREATE INDEX "event_subscriptions_tenant_status_idx"
  ON "event_subscriptions" ("tenant_id", "status");

ALTER TABLE "event_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_subscriptions" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "event_subscriptions"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "event_subscriptions"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- ── 2. event_subscription_deliveries ──────────────────────────────────────────
-- analytics: excluded (outbound payloads hold personal data: assignee email)
CREATE TABLE "event_subscription_deliveries" (
  "id"               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"        uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "subscription_id"  uuid        NOT NULL,
  "outbox_event_id"  uuid,
  "delivery_id"      uuid        NOT NULL UNIQUE,
  "event_type"       text        NOT NULL,
  "work_item_id"     uuid,
  "sequence"         bigint      NOT NULL,
  "occurred_at"      timestamptz NOT NULL,
  "data"             jsonb,
  "subject_user_ids" text[]      NOT NULL DEFAULT '{}'::text[],
  "status"           text        NOT NULL,
  "delivered_at"     timestamptz,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "event_subscription_deliveries_tenant_id_id_unique"
    UNIQUE ("tenant_id", "id"),
  CONSTRAINT "event_subscription_deliveries_status_check"
    CHECK ("status" IN ('held', 'queued', 'delivered', 'exhausted', 'dropped')),
  CONSTRAINT "event_subscription_deliveries_subscription_fk"
    FOREIGN KEY ("tenant_id", "subscription_id")
    REFERENCES "event_subscriptions"("tenant_id", "id")
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX "event_subscription_deliveries_sub_outbox_unique"
  ON "event_subscription_deliveries" ("subscription_id", "outbox_event_id")
  WHERE "outbox_event_id" IS NOT NULL;

CREATE INDEX "event_subscription_deliveries_tenant_sub_created_idx"
  ON "event_subscription_deliveries" ("tenant_id", "subscription_id", "created_at" DESC);

CREATE INDEX "event_subscription_deliveries_tenant_status_occurred_idx"
  ON "event_subscription_deliveries" ("tenant_id", "status", "occurred_at");

CREATE INDEX "event_subscription_deliveries_held_replay_idx"
  ON "event_subscription_deliveries" ("tenant_id", "subscription_id", "work_item_id", "sequence")
  WHERE "status" = 'held';

ALTER TABLE "event_subscription_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_subscription_deliveries" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "event_subscription_deliveries"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "event_subscription_deliveries"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- ── 3. event_subscription_attempts ────────────────────────────────────────────
-- analytics: excluded (delivery log: endpoint errors and latency)
CREATE TABLE "event_subscription_attempts" (
  "id"              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"       uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "delivery_row_id" uuid        NOT NULL,
  "attempt_number"  integer     NOT NULL,
  "status"          text        NOT NULL,
  "http_status"     integer,
  "latency_ms"      integer,
  "error_category"  text,
  "error"           text,
  "next_retry_at"   timestamptz,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "event_subscription_attempts_status_check"
    CHECK ("status" IN ('pending', 'success', 'failed', 'exhausted')),
  CONSTRAINT "event_subscription_attempts_error_category_check"
    CHECK (
      "error_category" IS NULL
      OR "error_category" IN ('timeout', 'http_status', 'network', 'egress_blocked', 'tls')
    ),
  CONSTRAINT "event_subscription_attempts_error_length_check"
    CHECK ("error" IS NULL OR char_length("error") <= 500),
  CONSTRAINT "event_subscription_attempts_delivery_fk"
    FOREIGN KEY ("tenant_id", "delivery_row_id")
    REFERENCES "event_subscription_deliveries"("tenant_id", "id")
    ON DELETE CASCADE
);

CREATE INDEX "event_subscription_attempts_tenant_delivery_idx"
  ON "event_subscription_attempts" ("tenant_id", "delivery_row_id", "attempt_number");

CREATE INDEX "event_subscription_attempts_tenant_created_idx"
  ON "event_subscription_attempts" ("tenant_id", "created_at");

ALTER TABLE "event_subscription_attempts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_subscription_attempts" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "event_subscription_attempts"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "event_subscription_attempts"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- ── 4. work_item_event_sequences ──────────────────────────────────────────────
-- analytics: excluded (delivery bookkeeping)
CREATE TABLE "work_item_event_sequences" (
  "tenant_id"     uuid   NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "work_item_id"  uuid   NOT NULL,
  "last_sequence" bigint NOT NULL DEFAULT 0,
  PRIMARY KEY ("tenant_id", "work_item_id")
);

ALTER TABLE "work_item_event_sequences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "work_item_event_sequences" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "work_item_event_sequences"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "work_item_event_sequences"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- ── 5. outbox_events.subscriptions_fanned_out_at + backfill ───────────────────
-- Locking: ADD COLUMN ... DEFAULT now() + DROP DEFAULT is metadata-only in
-- Postgres 11+ (no table rewrite, no row locks). The partial index
-- outbox_events_subscriptions_unfanned_idx is built outside Drizzle's
-- migration transaction via CREATE INDEX CONCURRENTLY IF NOT EXISTS in
-- run-migrations.ts so writes to outbox_events are never blocked.
ALTER TABLE "outbox_events"
  ADD COLUMN IF NOT EXISTS "subscriptions_fanned_out_at" timestamptz DEFAULT now();

ALTER TABLE "outbox_events"
  ALTER COLUMN "subscriptions_fanned_out_at" DROP DEFAULT;

-- ── 6. outbound_data_register_entries.event_subscription_id FK + guard ────────
ALTER TABLE "outbound_data_register_entries"
  ADD COLUMN IF NOT EXISTS "event_subscription_id" uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'outbound_data_register_subscription_fk'
      AND conrelid = 'outbound_data_register_entries'::regclass
  ) THEN
    ALTER TABLE "outbound_data_register_entries"
      ADD CONSTRAINT "outbound_data_register_subscription_fk"
      FOREIGN KEY ("tenant_id", "event_subscription_id")
      REFERENCES "event_subscriptions"("tenant_id", "id")
      ON DELETE SET NULL ("event_subscription_id");
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION "outbound_data_register_entries_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  allowed outbound_data_register_entries%ROWTYPE;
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

  -- 2. On an already-retired row, allow ONLY:
  --    - FK ON DELETE SET NULL clearing event_subscription_id / connector_installation_id / registered_service_id
  --    - user-erasure redacting created_by / retired_by (when kind = 'user') to '[REDACTED]'
  --    Every other column (including columns added later) must match OLD exactly.
  IF OLD.status = 'retired' THEN
    allowed := OLD;

    IF NEW.event_subscription_id IS NULL THEN
      allowed.event_subscription_id := NULL;
    END IF;

    IF NEW.connector_installation_id IS NULL THEN
      allowed.connector_installation_id := NULL;
    END IF;

    IF NEW.registered_service_id IS NULL THEN
      allowed.registered_service_id := NULL;
    END IF;

    IF OLD.created_by_kind = 'user'
       AND OLD.created_by IS NOT NULL
       AND NEW.created_by = '[REDACTED]' THEN
      allowed.created_by := '[REDACTED]';
    END IF;

    IF OLD.retired_by_kind = 'user'
       AND OLD.retired_by IS NOT NULL
       AND NEW.retired_by = '[REDACTED]' THEN
      allowed.retired_by := '[REDACTED]';
    END IF;

    IF NEW IS DISTINCT FROM allowed THEN
      RAISE EXCEPTION 'retired outbound_data_register_entries rows are immutable except for FK clearing and user erasure redaction'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

-- ── 7. Grants (REVOKE default privileges first) ───────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'REVOKE ALL ON event_subscriptions FROM app_user';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON event_subscriptions TO app_user';
    EXECUTE 'REVOKE ALL ON event_subscription_deliveries FROM app_user';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON event_subscription_deliveries TO app_user';
    EXECUTE 'REVOKE ALL ON event_subscription_attempts FROM app_user';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON event_subscription_attempts TO app_user';
    EXECUTE 'REVOKE ALL ON work_item_event_sequences FROM app_user';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON work_item_event_sequences TO app_user';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tenant_purge_role') THEN
    EXECUTE 'REVOKE ALL ON event_subscriptions FROM tenant_purge_role';
    EXECUTE 'GRANT SELECT, DELETE ON event_subscriptions TO tenant_purge_role';
    EXECUTE 'REVOKE ALL ON event_subscription_deliveries FROM tenant_purge_role';
    EXECUTE 'GRANT SELECT, DELETE ON event_subscription_deliveries TO tenant_purge_role';
    EXECUTE 'REVOKE ALL ON event_subscription_attempts FROM tenant_purge_role';
    EXECUTE 'GRANT SELECT, DELETE ON event_subscription_attempts TO tenant_purge_role';
    EXECUTE 'REVOKE ALL ON work_item_event_sequences FROM tenant_purge_role';
    EXECUTE 'GRANT SELECT, DELETE ON work_item_event_sequences TO tenant_purge_role';
  END IF;
END
$$;

-- ── 8. Extend admin_audit_log action CHECK ────────────────────────────────────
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
        'workflow.copied_fields_updated', 'source.updated', 'source.revision_reset',
        'event_subscription.created', 'event_subscription.updated',
        'event_subscription.approved', 'event_subscription.disabled',
        'event_subscription.enabled', 'event_subscription.secret_rotated',
        'event_subscription.deleted', 'event_subscription.tested'
    ])
) NOT VALID;

ALTER TABLE admin_audit_log VALIDATE CONSTRAINT audit_log_action_check;

SET LOCAL lock_timeout = DEFAULT;
