-- ============================================================
-- Migration: 0185_tenant_settings_line_items_capability
-- #1477 -- ADR-030 Decision 7, ADR-026
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- ALTER TABLE "tenant_settings" DROP COLUMN IF EXISTS "line_items_enabled";
--
-- line_items_enabled: whether this tenant may define a line-items field. It replaces the two
-- compile-time flags that switched the type on for every tenant at once. Off by default, so no
-- existing tenant gains the type. Only platform staff change it (PATCH /admin/tenants/:id/capabilities).
-- The table's existing RLS policies and app_user grants already cover the column.
-- analytics: excluded (tenant configuration, not business data)

ALTER TABLE "tenant_settings"
  ADD COLUMN "line_items_enabled" boolean NOT NULL DEFAULT false;
