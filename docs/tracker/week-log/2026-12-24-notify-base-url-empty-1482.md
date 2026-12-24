## 2026-12-24 — An empty NOTIFY_BASE_URL no longer stops the backend (#1482)

**Session type:** Code (bug fix)
**Issue:** #1482
**Branch:** `fix/PLAT-1482-empty-notify-base-url`

Found by the #691 vendor-approval walk-through, on a clean checkout: `./setup.sh` finished, but `ow-backend` restarted in
a loop, so checklist item 4 ("bootstrap runs clean") could not be completed.

### Done

- `packages/config/src/env.ts`: `NOTIFY_BASE_URL` reads an empty string as unset before the URL check. `.env.example`
  has shipped the line empty since #1220, and `setup.sh` copies that file to `.env.local`.
- `packages/config/src/env.test.ts`: an empty value is unset; an empty value with WhatsApp alerts switched on still
  fails; a value that is not a URL is still refused. The http-only refusal test is unchanged.

### Good to know

- Before the fix, the config test file itself failed to load on a checkout whose `.env.local` came from the example,
  because the tests read that file. That is the cheapest reproduction of the bug.
- The backend and worker images hold a copy of the source, so a running stack picks the fix up only after a rebuild.

### Verification

- `pnpm --filter @platform/config exec vitest run`: 152 passed. `tsc --noEmit` clean in `packages/config` and
  `packages/notifications`. ESLint clean on the two changed files.
