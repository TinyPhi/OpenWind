## 2026-12-23 — module code reads only the installed module list (#1437)

**Session type:** Bug fix
**PR:** the one that closes #1437
**Branch:** `fix/PLAT-1437-module-install-narrow-read`

Follow-up S-10 of the #1220 re-review.

- `installModule` loaded the whole tenant row, with every user's WhatsApp consent and number (ADR-025),
  to look at one list. It now reads only `config -> 'installed_modules'`.
- `listModules` did the same and is changed too. Otherwise `module-service.ts` would have to stay on the
  list of files allowed to read the whole row.
- `module-service.ts` is off that list, so `tenant-config-exposure.architecture.test.ts` now fails if a
  whole-row read comes back.
