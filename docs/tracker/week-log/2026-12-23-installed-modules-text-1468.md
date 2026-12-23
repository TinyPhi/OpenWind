## 2026-12-23 — only text entries count in a tenant's installed module list (#1468)

**Session type:** Bug fix
**PR:** the one that closes #1468
**Branch:** `fix/PLAT-1468-installed-modules-text`

Suggestion S-1 of the #1452 review.

### Done

- `readInstalledModules` in `apps/api/src/services/module-service.ts` cast `config.installed_modules` to
  `string[]` without checking its entries, so a hand-edited config with a number, `null` or an object in
  the list kept it through every install and uninstall.
- It now keeps only string entries and logs a warning with the tenant and the number dropped. The others
  leave the list the next time an install or uninstall writes it.

### Good to know

- An uninstall of a module that is not installed writes nothing, so the other entries stay until the
  next write.
- Not in this change: the same unchecked cast in `apps/worker/src/sandbox-reset-worker.ts`, and
  `apps/worker/src/demo-pack/cli.ts`, which counts any entry as an installed module.

### Verification

- Two new isolation tests (install and uninstall with a mixed list) failed on the old code and pass now.
  A third pins that the module list still marks a text entry as installed.
- Run against a local embedded Postgres 16 with the migrations applied, not the dev stack.
