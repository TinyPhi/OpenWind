-- Migration: 0178_tenants_identity_cleanup
-- analytics: excluded (no new table: one nullable column on tenants, not in the analytics grant)
--
-- DOWN MIGRATION (rollback):
--   REVOKE UPDATE (identity_cleanup_at) ON tenants FROM tenant_lifecycle_role;
--   ALTER TABLE tenants DROP COLUMN identity_cleanup_at;
--
-- A purge removes the tenant's data from OpenWind and leaves its Zitadel organisation, with each
-- user's name, e-mail and phone (#1265, docs/specs/tenant-purge-identity-cleanup.md). The purged
-- tombstone keeps `zitadel_org_id`, so the id alone cannot say whether the organisation is still
-- there: a sandbox delete removes it, an operator removes a real tenant's. This column records the
-- moment the organisation was deleted. Outstanding = status 'purged', zitadel_org_id set, this NULL.
--
-- Only tenant_lifecycle_role may write it (the sandbox delete worker, and the operator command that
-- deletes the organisation). No other role is granted it, and platform_admin_role does not read it.
--
-- Locking: adding a nullable column with no default changes the catalog only (no table rewrite);
-- `tenants` holds one row per customer.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS identity_cleanup_at timestamptz;

GRANT UPDATE (identity_cleanup_at) ON tenants TO tenant_lifecycle_role;
