## 2026-12-23 — module install fails clearly when the tenant is gone (#1438)

**Session type:** Bug fix
**PR:** the one that closes #1438
**Branch:** `fix/PLAT-1438-module-install-missing-tenant`

Follow-up S-11 of the #1220 re-review.

- `installModule` throws "Tenant not found" when the tenant row is gone by the time the seed has run. It
  used to treat the missing row as an empty list; the insert into `tenant_module_versions` then failed on
  its foreign key, so the list was not saved but the logged error did not say why.
- Only the server log changes: the route answers 500 "Failed to install module" either way. A normal tenant
  deletion or purge keeps the row, so this needs the row itself to be removed. No changelog entry.
- New isolation tests: install and uninstall for a missing tenant, and two installs at once, which must
  both end up in `installed_modules`. Without the row lock the last one fails.
