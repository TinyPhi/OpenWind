-- ============================================================
-- Migration: 0170_superset_erasure_requests
-- #1212 -- docs/specs/superset-erasure-requests.md
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- DROP POLICY IF EXISTS "tenant_write" ON "superset_erasure_requests";
-- DROP POLICY IF EXISTS "tenant_read" ON "superset_erasure_requests";
-- ALTER TABLE "superset_erasure_requests" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "superset_erasure_requests";
--
-- superset_erasure_requests: what Superset still owes the platform to erase (#1212).
-- The reconcile sweep used to read this from admin_audit_log, which the access-log retention
-- sweep trims to 90 days (0158), so an erasure open at day 90 left the monitoring. This table is
-- the working state and is never touched by that sweep: access_log_retention_role has no grant on
-- it. The audit rows (deleted, purge.completed, superset_erasure.*) are still written, as the trail.
--
-- tenant_id has no foreign key, like admin_audit_log: the row of a purged or deleted sandbox tenant
-- is exactly what this table keeps, and a foreign key would make deleting the tenant row fail.
-- subject is the Zitadel user id and is kept only while the request is open: the worker needs it to
-- retry. Closing nulls it and subject_hash (CHECK, not only code). app_user cannot DELETE and can update only
-- the columns a request's life changes.
-- Erasure inventory: it is a tenant table kept through a tenant purge (ERASURE_EXEMPT_TABLES). Its subject
-- column does not match the per-user erasure guard's naming pattern, so it needs no entry there; it holds the
-- erased person's own id on purpose, until Superset has erased them.
-- requested_at is when the platform first erased them (the 30-day clock starts there and never restarts);
-- renewed_at is the latest time the same erasure was asked for again while still owed (a person erased,
-- re-invited and erased again). A job closes a request only if both are not after the time Superset
-- finished, so a second erasure that happened after that is never closed by the first job's completion.
-- analytics: excluded (erasure bookkeeping holding a user id while open; not business data)

CREATE TABLE "superset_erasure_requests" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"    uuid NOT NULL,
  "kind"         text NOT NULL,
  "subject"      text,
  "subject_hash" uuid,
  "requested_at" timestamptz NOT NULL,
  "renewed_at"   timestamptz,
  "state"        text NOT NULL DEFAULT 'open',
  "breached_at"  timestamptz,
  "failed_at"    timestamptz,
  "completed_at" timestamptz,
  "summary"      jsonb,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "superset_erasure_requests_kind_check"
    CHECK ("kind" IN ('user', 'tenant')),
  CONSTRAINT "superset_erasure_requests_state_check"
    CHECK ("state" IN ('open', 'failed', 'completed')),
  CONSTRAINT "superset_erasure_requests_tenant_no_subject_check"
    CHECK ("kind" = 'user' OR ("subject" IS NULL AND "subject_hash" IS NULL)),
  CONSTRAINT "superset_erasure_requests_user_has_subject_check"
    CHECK (
      "state" = 'completed' OR "kind" = 'tenant'
      OR ("subject" IS NOT NULL AND "subject_hash" IS NOT NULL)
    ),
  CONSTRAINT "superset_erasure_requests_completed_no_identifier_check"
    CHECK ("state" <> 'completed' OR ("subject" IS NULL AND "subject_hash" IS NULL)),
  CONSTRAINT "superset_erasure_requests_completed_at_check"
    CHECK (("state" = 'completed') = ("completed_at" IS NOT NULL)),
  CONSTRAINT "superset_erasure_requests_failed_at_check"
    CHECK ("state" <> 'failed' OR "failed_at" IS NOT NULL),
  CONSTRAINT "superset_erasure_requests_summary_object_check"
    CHECK ("summary" IS NULL OR jsonb_typeof("summary") = 'object')
);

-- At most one request that is still owed per user, or per tenant (subject_hash is NULL for a
-- tenant request, so the index treats NULLs as equal).
CREATE UNIQUE INDEX "superset_erasure_requests_owed_unique"
  ON "superset_erasure_requests" ("tenant_id", "kind", "subject_hash") NULLS NOT DISTINCT
  WHERE "state" <> 'completed';

-- What the reconcile sweep reads: a tenant's requests that are still owed, oldest first.
CREATE INDEX "superset_erasure_requests_owed_idx"
  ON "superset_erasure_requests" ("tenant_id", "requested_at")
  WHERE "state" <> 'completed';

ALTER TABLE "superset_erasure_requests" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "superset_erasure_requests"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "superset_erasure_requests"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    -- UPDATE is column-scoped: tenant_id, kind, requested_at and created_at are fixed at insert, so code
    -- running in a tenant's context cannot rewrite when the debt began or move it to another tenant.
    EXECUTE 'GRANT SELECT, INSERT ON superset_erasure_requests TO app_user';
    EXECUTE 'GRANT UPDATE (subject, subject_hash, renewed_at, state, breached_at, failed_at, completed_at, summary, updated_at) ON superset_erasure_requests TO app_user';
  END IF;
END
$$;
