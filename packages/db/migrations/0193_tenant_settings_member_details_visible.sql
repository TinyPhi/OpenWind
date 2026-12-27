-- ============================================================
-- Migration: 0193_tenant_settings_member_details_visible
-- #1687
-- ============================================================
--
-- DOWN MIGRATION (rollback):
-- ALTER TABLE "tenant_settings" DROP COLUMN IF EXISTS "member_details_visible";
--
-- member_details_visible: whether a person holding only the `user` role sees other members' e-mail,
-- login, roles, title and department. On by default, so no tenant changes until an administrator
-- turns it off (PATCH /admin/tenant-settings). The table's existing RLS policies and app_user grants
-- already cover the column.
-- analytics: excluded (tenant configuration, not business data)

ALTER TABLE "tenant_settings"
  ADD COLUMN "member_details_visible" boolean NOT NULL DEFAULT true;
