-- ============================================================
-- Migration: 0182_tenant_module_versions
-- #1253 -- docs/specs/module-upgrade-workflow.md (T1), ADR-004 CF-03
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- DROP POLICY IF EXISTS "tenant_write" ON "tenant_module_versions";
-- DROP POLICY IF EXISTS "tenant_read" ON "tenant_module_versions";
-- ALTER TABLE "tenant_module_versions" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "tenant_module_versions";
--
-- tenant_module_versions: the last module version fully applied to a tenant, so a later upgrade
-- can tell which seed changes the tenant has not received yet.
-- One row per (tenant, module). A module the tenant installed through an installer gets its row
-- there; a missing row means the baseline version 0.0.1 (no backfill migration).
-- The row is NOT evidence that the module is installed: tenants.config.installed_modules stays
-- the authority for that, and uninstalling a module leaves its row behind.
-- applied_at is NULL for a row created by a failed upgrade attempt (the runner, a later PR).
-- last_error holds a SQLSTATE and a file name only, never Postgres error detail.
-- analytics: excluded (operational bookkeeping, no business data)

CREATE TABLE "tenant_module_versions" (
  "tenant_id"       uuid        NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "module_slug"     text        NOT NULL,
  "applied_version" text        NOT NULL DEFAULT '0.0.1',
  "applied_at"      timestamptz,
  "last_error"      text,
  "next_attempt_at" timestamptz,
  PRIMARY KEY ("tenant_id", "module_slug"),
  CONSTRAINT "tenant_module_versions_slug_format"
    CHECK ("module_slug" ~ '^[a-z0-9-]+$'),
  CONSTRAINT "tenant_module_versions_version_format"
    CHECK ("applied_version" ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  -- A SQLSTATE and a file name only: a cap keeps Postgres error detail (which can hold tenant values) out.
  CONSTRAINT "tenant_module_versions_last_error_length"
    CHECK ("last_error" IS NULL OR length("last_error") <= 200)
);

CREATE INDEX "tenant_module_versions_sweep_idx"
  ON "tenant_module_versions" ("module_slug", "next_attempt_at");

ALTER TABLE "tenant_module_versions" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "tenant_module_versions"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "tenant_module_versions"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_module_versions TO app_user';
  END IF;
END
$$;
