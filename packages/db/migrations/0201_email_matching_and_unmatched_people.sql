-- ============================================================
-- Migration: 0200_email_matching_and_unmatched_people
-- Integration contract T10 (#1606, docs/specs/integration-contract.md R12, V7):
-- 1. org_employees.email_verified + verified-email lookup index.
-- 2. unmatched_people table with RLS, composite FK to registered_services,
--    work_item_id FK to entity_instances, app_user/tenant_purge_role grants,
--    and admin_audit_log action 'unmatched_person.resolved'.
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- DROP POLICY IF EXISTS "tenant_write" ON "unmatched_people";
-- DROP POLICY IF EXISTS "tenant_read" ON "unmatched_people";
-- ALTER TABLE "unmatched_people" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "unmatched_people" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "unmatched_people";
-- DROP INDEX IF EXISTS "org_employees_verified_email_idx";
-- ALTER TABLE "org_employees" DROP COLUMN IF EXISTS "email_verified";
-- NOTE: admin_audit_log is append-only; leave widened audit_log_action_check in place on rollback.
--
-- Locking:
--   - org_employees is small per tenant (not in LARGE_TABLES); adding a NOT NULL
--     boolean column with a constant default (false) is metadata-only in Postgres 11+.
--   - unmatched_people is a new empty table; its REFERENCES entity_instances(id)
--     takes SHARE ROW EXCLUSIVE on entity_instances briefly during CREATE TABLE,
--     guarded by SET LOCAL lock_timeout = '5s'.
--   - admin_audit_log is not in LARGE_TABLES; DROP/ADD CONSTRAINT ... NOT VALID +
--     VALIDATE CONSTRAINT is guarded by SET LOCAL lock_timeout = '5s'.

SET LOCAL lock_timeout = '5s';

-- ── 1. org_employees.email_verified ──────────────────────────────────────────
ALTER TABLE "org_employees"
  ADD COLUMN IF NOT EXISTS "email_verified" boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "org_employees_verified_email_idx"
  ON "org_employees" ("tenant_id", lower("email"))
  WHERE "email_verified" = true AND "user_id" IS NOT NULL;

-- ── 2. unmatched_people ──────────────────────────────────────────────────────
-- analytics: excluded (holds unmatched external email addresses and admin resolution user ids; not a reporting source)
CREATE TABLE "unmatched_people" (
  "id"                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"         uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "email"             text        NOT NULL,
  "kind"              text        NOT NULL,
  "source_service_id" uuid,
  "work_item_id"      uuid        NOT NULL REFERENCES entity_instances(id) ON DELETE CASCADE,
  "first_seen_at"     timestamptz NOT NULL DEFAULT now(),
  "resolved_at"       timestamptz,
  "resolved_user_id"  text,
  "resolved_by"       text,
  CONSTRAINT "unmatched_people_kind_check"
    CHECK ("kind" IN ('assignee', 'performed_by')),
  CONSTRAINT "unmatched_people_email_nonempty"
    CHECK (char_length(btrim("email")) > 0 AND char_length("email") <= 320),
  CONSTRAINT "unmatched_people_resolution_all_or_nothing"
    CHECK (
      (
        "resolved_at" IS NULL
        AND "resolved_user_id" IS NULL
        AND "resolved_by" IS NULL
      )
      OR (
        "resolved_at" IS NOT NULL
        AND "resolved_user_id" IS NOT NULL
        AND "resolved_by" IS NOT NULL
      )
    ),
  CONSTRAINT "unmatched_people_service_fk"
    FOREIGN KEY ("tenant_id", "source_service_id")
    REFERENCES "registered_services"("tenant_id", "id")
    ON DELETE SET NULL ("source_service_id")
);

CREATE INDEX "unmatched_people_tenant_idx"
  ON "unmatched_people" ("tenant_id");

CREATE INDEX "unmatched_people_unresolved_idx"
  ON "unmatched_people" ("tenant_id", "resolved_at", "first_seen_at" DESC);

CREATE INDEX "unmatched_people_email_unresolved_idx"
  ON "unmatched_people" ("tenant_id", lower("email"))
  WHERE "resolved_at" IS NULL;

ALTER TABLE "unmatched_people" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "unmatched_people" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "unmatched_people"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "unmatched_people"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- ── 3. Grants ────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'REVOKE ALL ON unmatched_people FROM app_user';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON unmatched_people TO app_user';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tenant_purge_role') THEN
    EXECUTE 'REVOKE ALL ON unmatched_people FROM tenant_purge_role';
    EXECUTE 'GRANT SELECT, DELETE ON unmatched_people TO tenant_purge_role';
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
        'workflow.copied_fields_updated', 'source.updated', 'source.revision_reset',
        'workflow.transition_outcome_updated',
        'pack.owner_reassigned',
        'data_register.entry_written', 'data_register.entry_retired',
        'event_subscription.created', 'event_subscription.updated',
        'event_subscription.approved', 'event_subscription.disabled',
        'event_subscription.enabled', 'event_subscription.secret_rotated',
        'event_subscription.deleted', 'event_subscription.tested',
        'unmatched_person.resolved'
    ])
) NOT VALID;

ALTER TABLE admin_audit_log VALIDATE CONSTRAINT audit_log_action_check;

-- ── 5. Allow per-user erasure to redact workflow_events.comment & performedBy metadata ──
-- 0147 restricted app_user UPDATE on workflow_events to (metadata, actor_id, origin_performer_user_id),
-- and 0148 limited editable metadata keys. Source-updates record performedByUserId /
-- performedByName / performedByEmail in metadata and the performer name in comment, so
-- per-user erasure needs redaction-only permission on those fields.
GRANT UPDATE (comment) ON workflow_events TO app_user;

CREATE OR REPLACE FUNCTION workflow_events_comment_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.comment IS DISTINCT FROM OLD.comment
     AND (NEW.comment IS DISTINCT FROM '[REDACTED]' OR OLD.comment IS NULL) THEN
    RAISE EXCEPTION 'workflow_events.comment may only be redacted' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS workflow_events_comment_guard ON workflow_events;
CREATE TRIGGER workflow_events_comment_guard
  BEFORE UPDATE OF comment ON workflow_events
  FOR EACH ROW EXECUTE FUNCTION workflow_events_comment_guard();

CREATE OR REPLACE FUNCTION workflow_events_metadata_guard() RETURNS trigger AS $$
DECLARE
  editable text[] := ARRAY['fileIds', 'mentions', 'mentionIdentifiers', 'text',
                           'actorName', 'actingPersonId', 'changed',
                           'performedByUserId', 'performedByName', 'performedByEmail'];
  redacted jsonb := to_jsonb('[REDACTED]'::text);
BEGIN
  IF NEW.metadata IS NOT DISTINCT FROM OLD.metadata THEN
    RETURN NEW;
  END IF;
  IF jsonb_typeof(OLD.metadata) IS DISTINCT FROM 'object'
     OR jsonb_typeof(NEW.metadata) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'workflow_events.metadata must stay an object' USING ERRCODE = '42501';
  END IF;
  IF (OLD.metadata - editable) IS DISTINCT FROM (NEW.metadata - editable) THEN
    RAISE EXCEPTION 'workflow_events.metadata: only fileIds, mentions, mentionIdentifiers, text, actorName, actingPersonId, changed, performedByUserId, performedByName and performedByEmail may be edited'
      USING ERRCODE = '42501';
  END IF;
  IF NEW.metadata -> 'actingPersonId' IS DISTINCT FROM OLD.metadata -> 'actingPersonId'
     AND (NEW.metadata -> 'actingPersonId' IS DISTINCT FROM redacted
          OR OLD.metadata -> 'actingPersonId' IS NULL) THEN
    RAISE EXCEPTION 'workflow_events.metadata.actingPersonId may only be redacted' USING ERRCODE = '42501';
  END IF;
  IF NEW.metadata -> 'actorName' IS DISTINCT FROM OLD.metadata -> 'actorName'
     AND (NEW.metadata -> 'actorName' IS DISTINCT FROM redacted
          OR OLD.metadata -> 'actorName' IS NULL) THEN
    RAISE EXCEPTION 'workflow_events.metadata.actorName may only be redacted' USING ERRCODE = '42501';
  END IF;
  IF NEW.metadata -> 'performedByUserId' IS DISTINCT FROM OLD.metadata -> 'performedByUserId'
     AND (NEW.metadata -> 'performedByUserId' IS DISTINCT FROM redacted
          OR OLD.metadata -> 'performedByUserId' IS NULL) THEN
    RAISE EXCEPTION 'workflow_events.metadata.performedByUserId may only be redacted' USING ERRCODE = '42501';
  END IF;
  IF NEW.metadata -> 'performedByName' IS DISTINCT FROM OLD.metadata -> 'performedByName'
     AND (NEW.metadata -> 'performedByName' IS DISTINCT FROM redacted
          OR OLD.metadata -> 'performedByName' IS NULL) THEN
    RAISE EXCEPTION 'workflow_events.metadata.performedByName may only be redacted' USING ERRCODE = '42501';
  END IF;
  IF NEW.metadata -> 'performedByEmail' IS DISTINCT FROM OLD.metadata -> 'performedByEmail'
     AND (NEW.metadata -> 'performedByEmail' IS DISTINCT FROM redacted
          OR OLD.metadata -> 'performedByEmail' IS NULL) THEN
    RAISE EXCEPTION 'workflow_events.metadata.performedByEmail may only be redacted' USING ERRCODE = '42501';
  END IF;
  IF NEW.metadata -> 'changed' IS DISTINCT FROM OLD.metadata -> 'changed' THEN
    IF jsonb_typeof(OLD.metadata -> 'changed') IS DISTINCT FROM 'object'
       OR jsonb_typeof(NEW.metadata -> 'changed') IS DISTINCT FROM 'object'
       OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(OLD.metadata -> 'changed') AS k)
          IS DISTINCT FROM
          (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(NEW.metadata -> 'changed') AS k)
       OR EXISTS (
         SELECT 1
         FROM jsonb_each(OLD.metadata -> 'changed') AS o
         JOIN jsonb_each(NEW.metadata -> 'changed') AS n USING (key)
         WHERE o.value IS DISTINCT FROM n.value
           AND NOT (
             jsonb_typeof(o.value) = 'object' AND jsonb_typeof(n.value) = 'object'
             AND (o.value - 'old' - 'new') = (n.value - 'old' - 'new')
             AND (n.value -> 'old' IS NOT DISTINCT FROM o.value -> 'old' OR n.value -> 'old' = redacted)
             AND (n.value -> 'new' IS NOT DISTINCT FROM o.value -> 'new' OR n.value -> 'new' = redacted)
           )
       ) THEN
      RAISE EXCEPTION 'workflow_events.metadata.changed may only have its old/new values redacted'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

SET LOCAL lock_timeout = DEFAULT;
