-- analytics: excluded (grant only -- no new table)
--
-- ADR-025 Decision 5: WhatsApp ticket alerts keep each user's consent (with the phone number
-- they agreed to) and summary schedule in tenants.config, under `whatsapp_consent` and
-- `whatsapp_summary`. The tenant purge keeps the `tenants` row as a tombstone
-- (status = 'purged'), so it must strip those two keys from config, as it already clears logo.
--
-- The purge writes the tombstone as tenant_lifecycle_role (0143), whose UPDATE is
-- column-scoped (status, suspended_at, deletion_scheduled_at, updated_at; logo since 0155).
-- This adds config to that list. Ordinary requests never hold the role (it is granted to
-- app_user WITH INHERIT FALSE and switched to only by withTenantLifecycleContext), and
-- app_user already has UPDATE (config), so this gives the lifecycle paths nothing a request
-- connection could not already change.
--
-- Builds on 0143_tenant_lifecycle_role and 0155_sandbox_branding.
--
-- DOWN MIGRATION:
--   REVOKE UPDATE (config) ON tenants FROM tenant_lifecycle_role;

GRANT UPDATE (config) ON tenants TO tenant_lifecycle_role;
