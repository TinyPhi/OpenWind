-- ============================================================
-- Migration: 0183_tenant_messaging_credentials
-- #1228 -- ADR-025 Decision 6 (WhatsApp ticket alerts: each organisation's NMS credentials)
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- REVOKE SELECT (tenant_id, provider, api_key_ciphertext, templates)
--   ON tenant_messaging_credentials FROM messaging_credential_reader;
-- REVOKE USAGE ON SCHEMA public FROM messaging_credential_reader;
-- REVOKE messaging_credential_reader FROM app_user;
-- DROP ROLE IF EXISTS messaging_credential_reader;
-- DROP POLICY IF EXISTS "tenant_write" ON "tenant_messaging_credentials";
-- DROP POLICY IF EXISTS "tenant_read" ON "tenant_messaging_credentials";
-- ALTER TABLE "tenant_messaging_credentials" NO FORCE ROW LEVEL SECURITY;
-- ALTER TABLE "tenant_messaging_credentials" DISABLE ROW LEVEL SECURITY;
-- DROP TABLE IF EXISTS "tenant_messaging_credentials";
--
-- tenant_messaging_credentials: one row per organisation and messaging provider, holding what
-- OpenWind needs to send that organisation's WhatsApp ticket alerts through its own NMS project.
--   api_key_ciphertext  the NMS project key, encrypted with OpenBao Transit (or the dev-only
--                       local provider) with tenant_id as the derived context, so a ciphertext
--                       copied to another tenant's row does not decrypt. Never plaintext.
--   sender_number       the sender the organisation chose at NMS (ADR-025 Decision 9), E.164.
--                       Display only: NMS decides the sender.
--   templates           alert key -> {templateId, language, variables, button?} (Decision 7),
--                       validated in packages/notifications before it is written.
--   updated_by          Zitadel user id of the admin who last saved the row; nulled by per-user
--                       erasure (apps/api/src/services/user-erasure.ts).
-- No row means WhatsApp is unavailable for that organisation (Decision 6).
--
-- The primary key (tenant_id, provider) leads with tenant_id, so it is both the tenant_id index
-- and the index for the only query pattern (one tenant's row for one provider); no extra index.
--
-- RLS is enabled AND forced (the table owner is subject to it too); superusers still bypass it.
--
-- Column-level access (ADR-025 Decision 6, "only the code paths that decrypt can read
-- api_key_ciphertext"):
--   * app_user can SELECT every column EXCEPT api_key_ciphertext, so an ordinary request
--     (`SELECT *`, an export, a generic admin view) cannot read the ciphertext. It can still
--     INSERT and UPDATE api_key_ciphertext (save and replace the key) and DELETE the row.
--   * messaging_credential_reader (NOLOGIN, NOBYPASSRLS, granted to app_user WITH INHERIT FALSE,
--     the 0143 tenant_lifecycle_role shape) can SELECT only tenant_id, provider,
--     api_key_ciphertext and templates. The one decrypting helper switches to it with
--     SET LOCAL ROLE (packages/db withMessagingCredentialReadContext), with app.tenant_id set,
--     so the tenant RLS policies still confine the read.
-- Limits, stated honestly: both the API and the worker connect as app_user, and app_user may
-- SET ROLE to messaging_credential_reader, so this is a guard against accidental reads by other
-- code paths, not a boundary between processes. Which code switches role is code discipline
-- (one helper), as for tenant_purge_role (0158). The ciphertext alone is useless without a
-- Transit decrypt token (ADR-023 Decision 8).
--
-- analytics: excluded (secret)

CREATE TABLE "tenant_messaging_credentials" (
  "tenant_id"          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  "provider"           text NOT NULL,
  "api_key_ciphertext" text NOT NULL,
  "sender_number"      text NOT NULL,
  "templates"          jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_by"         text,
  CONSTRAINT "tenant_messaging_credentials_pkey" PRIMARY KEY ("tenant_id", "provider"),
  -- NMS is the only provider for v1 (ADR-025 OQ-3); a second one is a new value here.
  CONSTRAINT "tenant_messaging_credentials_provider_check"
    CHECK ("provider" IN ('nms')),
  CONSTRAINT "tenant_messaging_credentials_ciphertext_check"
    CHECK (length("api_key_ciphertext") > 0),
  CONSTRAINT "tenant_messaging_credentials_sender_number_check"
    CHECK ("sender_number" ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT "tenant_messaging_credentials_templates_object_check"
    CHECK (jsonb_typeof("templates") = 'object')
);

ALTER TABLE "tenant_messaging_credentials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_messaging_credentials" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_read" ON "tenant_messaging_credentials"
  FOR SELECT
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE POLICY "tenant_write" ON "tenant_messaging_credentials"
  FOR ALL
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'messaging_credential_reader') THEN
    CREATE ROLE messaging_credential_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    -- Strip default table-level grants from 001_setup.sql so column-scoped grants below actually hold.
    EXECUTE 'REVOKE ALL ON tenant_messaging_credentials FROM app_user';
    -- No api_key_ciphertext in the SELECT list: see the header.
    EXECUTE 'GRANT SELECT (tenant_id, provider, sender_number, templates, created_at, updated_at, updated_by) ON tenant_messaging_credentials TO app_user';
    EXECUTE 'GRANT INSERT (tenant_id, provider, api_key_ciphertext, sender_number, templates, created_at, updated_at, updated_by) ON tenant_messaging_credentials TO app_user';
    -- tenant_id, provider and created_at are fixed at insert.
    EXECUTE 'GRANT UPDATE (api_key_ciphertext, sender_number, templates, updated_at, updated_by) ON tenant_messaging_credentials TO app_user';
    -- Remove (admin) and tenant purge delete the row.
    EXECUTE 'GRANT DELETE ON tenant_messaging_credentials TO app_user';
    EXECUTE 'GRANT messaging_credential_reader TO app_user WITH INHERIT FALSE';
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO messaging_credential_reader;
GRANT SELECT (tenant_id, provider, api_key_ciphertext, templates)
  ON tenant_messaging_credentials TO messaging_credential_reader;
