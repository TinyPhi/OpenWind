-- Migration: 0181_tenants_demo_pack
-- analytics: excluded (no new table: two nullable columns on tenants, not in the analytics grant)
--
-- DOWN MIGRATION (rollback):
--   REVOKE SELECT (demo_pack, demo_pack_version) ON tenants FROM platform_admin_role;
--   REVOKE UPDATE (demo_pack, demo_pack_version) ON tenants FROM tenant_lifecycle_role;
--   ALTER TABLE tenants DROP CONSTRAINT IF EXISTS tenants_demo_pack_format;
--   ALTER TABLE tenants DROP COLUMN IF EXISTS demo_pack_version, DROP COLUMN IF EXISTS demo_pack;
--
-- ADR-022 Amendment 1 (accepted 2026-12-08), docs/specs/demo-packs.md T8 (#1261). A sandbox can be
-- created with a demo pack, and reset puts the same pack back after it wipes the business data. The
-- tenant records which pack it holds and which version of it was applied, so reset knows what to
-- re-apply and the platform-admin list can show it.
--
--   demo_pack          the pack id (the folder name under the host's packs directory), or NULL
--   demo_pack_version  the version of that pack that was last applied, as text, or NULL
--
-- The format check is the loader's own pack-id rule (PACK_ID_PATTERN in apps/worker/src/demo-pack/schema.ts)
-- and keeps the id a plain folder name: it is looked up against the packs installed on
-- the host and is never used as a path, but a value that could not be a pack id has no business here.
--
-- Grants (measured by an isolation test, not assumed):
--   * tenant_lifecycle_role already holds table-level INSERT on tenants, so provisioning can set both
--     columns when it creates the row. It gets column-level UPDATE on exactly these two, for a reset
--     that changes the pack and for recording the applied version.
--   * platform_admin_role is read-only on tenants (column-level SELECT only) and gets SELECT on exactly
--     these two so the list can show them. It cannot write them.
--   * No other role is granted either, and neither column is in the analytics grant.
--
-- Locking: adding nullable columns with no default changes the catalog only (no table rewrite), and the
-- CHECK is validated against a column that is NULL in every existing row; `tenants` holds one row per
-- customer.
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS demo_pack text,
  ADD COLUMN IF NOT EXISTS demo_pack_version text;

ALTER TABLE tenants
  ADD CONSTRAINT tenants_demo_pack_format
  CHECK (demo_pack IS NULL OR demo_pack ~ '^[a-z0-9][a-z0-9-]{0,63}$');

GRANT UPDATE (demo_pack, demo_pack_version) ON tenants TO tenant_lifecycle_role;
GRANT SELECT (demo_pack, demo_pack_version) ON tenants TO platform_admin_role;
