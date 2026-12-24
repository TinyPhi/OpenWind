-- ============================================================
-- Migration: 0187_registered_services
-- #1473 -- Service API keys (PR 1 of 3): registered_services table and api_keys.key_kind / service_id
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- DROP INDEX IF EXISTS "api_keys_tenant_service_idx";
-- ALTER TABLE "api_keys" DROP CONSTRAINT IF EXISTS "api_keys_key_kind_identity_check";
-- ALTER TABLE "api_keys" DROP CONSTRAINT IF EXISTS "api_keys_tenant_service_fk";
-- ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "service_id";
-- ALTER TABLE "api_keys" DROP COLUMN IF EXISTS "key_kind";
-- DROP POLICY IF EXISTS "tenant_write" ON "registered_services";
-- DROP POLICY IF EXISTS "tenant_read" ON "registered_services";
-- ALTER TABLE "registered_services" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "registered_services" DISABLE ROW LEVEL SECURITY;
-- DROP INDEX IF EXISTS "registered_services_tenant_source_slug_unique";
-- DROP INDEX IF EXISTS "registered_services_tenant_name_active_unique";
-- DROP INDEX IF EXISTS "registered_services_tenant_idx";
-- ALTER TABLE "registered_services" DROP CONSTRAINT IF EXISTS "registered_services_tenant_id_id_unique";
-- DROP TABLE IF EXISTS "registered_services";
--
-- registered_services: tenant-scoped registry of machine/service callers that
-- authenticate with a service API key (key_kind = 'service') without an
-- X-Acting-Person-Token (no human acting on their behalf).
--   status   'active' | 'disabled' — disabling a service immediately rejects
--            all of its service keys during auth lookup without deleting the
--            registry record or losing audit history.
--
-- RLS is enabled AND forced (table owner is subject to it too); superusers still bypass it.
--
-- analytics: excluded (service registry and auth metadata, no business data)

CREATE TABLE "registered_services" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "name"          text NOT NULL,
  "source_slug"   text,
  "contact_email" text NOT NULL,
  "status"        text NOT NULL DEFAULT 'active',
  "created_by"    text,
  "created_at"    timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "registered_services_name_length"
    CHECK (char_length(btrim("name")) > 0 AND char_length("name") <= 200),
  CONSTRAINT "registered_services_source_slug_format"
    CHECK ("source_slug" IS NULL OR "source_slug" ~ '^[a-z0-9-]{1,64}$'),
  CONSTRAINT "registered_services_contact_email_length"
    CHECK (char_length(btrim("contact_email")) > 0 AND char_length("contact_email") <= 320),
  CONSTRAINT "registered_services_status_check"
    CHECK ("status" IN ('active', 'disabled')),
  CONSTRAINT "registered_services_tenant_id_id_unique"
    UNIQUE ("tenant_id", "id")
);

CREATE INDEX "registered_services_tenant_idx"
  ON "registered_services" ("tenant_id");

CREATE UNIQUE INDEX "registered_services_tenant_name_active_unique"
  ON "registered_services" ("tenant_id", lower(btrim("name")))
  WHERE "status" = 'active';

-- One source slug per tenant, for the integration contract (#1472): a work item's
-- source system is the creating service's slug. Not filtered by status, so a
-- disabled service keeps its slug reserved; only an admin transfer moves it.
CREATE UNIQUE INDEX "registered_services_tenant_source_slug_unique"
  ON "registered_services" ("tenant_id", "source_slug")
  WHERE "source_slug" IS NOT NULL;

ALTER TABLE "registered_services" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "registered_services" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "registered_services"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "registered_services"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON registered_services TO app_user';
  END IF;
END
$$;

ALTER TABLE "api_keys"
  ADD COLUMN "key_kind" text NOT NULL DEFAULT 'partner'
    CHECK ("key_kind" IN ('partner', 'service'));

ALTER TABLE "api_keys"
  ADD COLUMN "service_id" uuid NULL;

ALTER TABLE "api_keys"
  ADD CONSTRAINT "api_keys_tenant_service_fk"
  FOREIGN KEY ("tenant_id", "service_id")
  REFERENCES "registered_services"("tenant_id", "id");

ALTER TABLE "api_keys"
  ADD CONSTRAINT "api_keys_key_kind_identity_check"
  CHECK (
    (
      "key_kind" = 'service'
      AND "service_id" IS NOT NULL
      AND "oidc_client_id" IS NULL
      AND "external_issuer" IS NULL
      AND "external_org_id" IS NULL
    )
    OR ("key_kind" = 'partner' AND "service_id" IS NULL)
  );

CREATE INDEX "api_keys_tenant_service_idx"
  ON "api_keys" ("tenant_id", "service_id")
  WHERE "service_id" IS NOT NULL;
