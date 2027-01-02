-- ============================================================
-- Migration: 0201_outbound_register_automation_rules
-- Outbound personal-data register R10 (#1805, Refs #1652, #1599):
-- 1. Add 'automation_rule' to flow_kind on outbound_data_register_entries and
--    outbound_data_register_notices.
-- 2. Add automation_rule_id composite FK (ON DELETE SET NULL) and update the
--    retired-row immutability trigger to allow FK clearing on rule deletion.
-- 3. Q-14 upgrade backfill: record existing webhook rules that already send
--    free text as active entries marked 'recorded at upgrade'.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- DELETE FROM "outbound_data_register_entries"
--   WHERE "flow_kind" = 'automation_rule' AND "admin_note" = 'recorded at upgrade';
-- ALTER TABLE "outbound_data_register_entries"
--   DROP CONSTRAINT IF EXISTS "outbound_data_register_automation_rule_fk";
-- ALTER TABLE "outbound_data_register_entries"
--   DROP COLUMN IF EXISTS "automation_rule_id";
-- ALTER TABLE "outbound_data_register_entries"
--   DROP CONSTRAINT IF EXISTS "outbound_data_register_flow_kind_check";
-- ALTER TABLE "outbound_data_register_entries"
--   ADD CONSTRAINT "outbound_data_register_flow_kind_check"
--   CHECK ("flow_kind" IN ('event_subscription', 'connector'));
-- ALTER TABLE "outbound_data_register_notices"
--   DROP CONSTRAINT IF EXISTS "outbound_data_register_notices_flow_kind_check";
-- ALTER TABLE "outbound_data_register_notices"
--   ADD CONSTRAINT "outbound_data_register_notices_flow_kind_check"
--   CHECK ("flow_kind" IN ('event_subscription', 'connector'));
-- ALTER TABLE "automation_rules"
--   DROP CONSTRAINT IF EXISTS "automation_rules_tenant_id_id_unique";
--
-- Locking:
--   - automation_rules, outbound_data_register_entries, and outbound_data_register_notices
--     are small config/register tables (none in LARGE_TABLES), guarded by lock_timeout.

SET LOCAL lock_timeout = '5s';

-- ── 1. Composite unique on automation_rules for tenant-scoped FK ─────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'automation_rules_tenant_id_id_unique'
      AND conrelid = 'automation_rules'::regclass
  ) THEN
    ALTER TABLE "automation_rules"
      ADD CONSTRAINT "automation_rules_tenant_id_id_unique"
      UNIQUE ("tenant_id", "id");
  END IF;
END
$$;

-- ── 2. Widen flow_kind CHECK on entries and notices ──────────────────────────
ALTER TABLE "outbound_data_register_entries"
  DROP CONSTRAINT IF EXISTS "outbound_data_register_flow_kind_check";
ALTER TABLE "outbound_data_register_entries"
  ADD CONSTRAINT "outbound_data_register_flow_kind_check"
  CHECK ("flow_kind" IN ('event_subscription', 'connector', 'automation_rule'));

ALTER TABLE "outbound_data_register_notices"
  DROP CONSTRAINT IF EXISTS "outbound_data_register_notices_flow_kind_check";
ALTER TABLE "outbound_data_register_notices"
  ADD CONSTRAINT "outbound_data_register_notices_flow_kind_check"
  CHECK ("flow_kind" IN ('event_subscription', 'connector', 'automation_rule'));

-- ── 3. Add automation_rule_id FK and update retired-row trigger ──────────────
ALTER TABLE "outbound_data_register_entries"
  ADD COLUMN IF NOT EXISTS "automation_rule_id" uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'outbound_data_register_automation_rule_fk'
      AND conrelid = 'outbound_data_register_entries'::regclass
  ) THEN
    ALTER TABLE "outbound_data_register_entries"
      ADD CONSTRAINT "outbound_data_register_automation_rule_fk"
      FOREIGN KEY ("tenant_id", "automation_rule_id")
      REFERENCES "automation_rules"("tenant_id", "id")
      ON DELETE SET NULL ("automation_rule_id");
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

    IF NEW.automation_rule_id IS NULL THEN
      allowed.automation_rule_id := NULL;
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

-- ── 4. Q-14 upgrade backfill for existing webhook rules sending free text ────
-- Records existing enabled/disabled rules whose webhook action has includePayload = true
-- so working rules keep sending without silent breakage (V5 exception, Q-14), and records
-- an admin notice per rule so admins are notified.
WITH inserted_entries AS (
  INSERT INTO "outbound_data_register_entries" (
  "tenant_id",
  "flow_kind",
  "flow_id",
  "automation_rule_id",
  "recipient_name",
  "recipient_hosts",
  "categories",
  "data_subjects",
  "purpose",
  "receiver_keeps_copy",
  "admin_note",
  "status",
  "created_by",
  "created_by_kind"
)
SELECT
  r."tenant_id",
  'automation_rule',
  r."id",
  r."id",
  left(btrim(r."name"), 200),
  array_agg(DISTINCT
    COALESCE(
      NULLIF(
        CASE
          WHEN lower(act->'config'->>'url') LIKE 'http://%' THEN regexp_replace(
            lower(substring(act->'config'->>'url' FROM '^[a-zA-Z]+://(?:[^/@?#]+@)?([^/?#]+)')),
            ':80$',
            ''
          )
          WHEN lower(act->'config'->>'url') LIKE 'https://%' THEN regexp_replace(
            lower(substring(act->'config'->>'url' FROM '^[a-zA-Z]+://(?:[^/@?#]+@)?([^/?#]+)')),
            ':443$',
            ''
          )
          ELSE lower(substring(act->'config'->>'url' FROM '^[a-zA-Z]+://(?:[^/@?#]+@)?([^/?#]+)'))
        END,
        ''
      ),
      'unknown'
    )
  ),
  ARRAY['free_text_note'],
  ARRAY['The tenant''s users; may include anyone the text names (customers, vendors, other third parties)'],
  'Syncing work-item notes back to the source system',
  true,
  'recorded at upgrade',
  'active',
  'system:upgrade',
  'service'
FROM "automation_rules" r,
  LATERAL jsonb_array_elements(r."actions") AS act
WHERE act->>'type' = 'webhook'
  AND COALESCE((act->'config'->>'includePayload')::boolean, false) = true
  AND NOT EXISTS (
    SELECT 1
    FROM "outbound_data_register_entries" e
    WHERE e."tenant_id" = r."tenant_id"
      AND e."flow_kind" = 'automation_rule'
      AND e."flow_id" = r."id"
      AND e."status" = 'active'
  )
  GROUP BY r."tenant_id", r."id", r."name"
  RETURNING "tenant_id", "flow_kind", "flow_id"
)
INSERT INTO "outbound_data_register_notices" (
  "tenant_id",
  "flow_kind",
  "flow_id",
  "category"
)
SELECT
  "tenant_id",
  "flow_kind",
  "flow_id",
  'free_text_note'
FROM inserted_entries
ON CONFLICT ("tenant_id", "flow_kind", "flow_id", "category") DO NOTHING;

SET LOCAL lock_timeout = DEFAULT;
