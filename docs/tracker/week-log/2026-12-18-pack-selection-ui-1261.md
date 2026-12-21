# 2026-12-18 — demo packs in the dashboard: the UI (#1261)

- **What:** the second PR of #1261 (the backend is #1384): a "Demo pack" picker in the New sandbox dialog, the pack shown on the list and in the detail panel, and a Reset that says what it will do and can forget the pack.
- **Design points:**
  - The pack decides the "standard business modules" box and locks it, because the API refuses the other combination; the picker is hidden when the server has no packs (production has no packs mount) or the lookup fails, so the form is unchanged there.
  - The pack-list request has its own mock in the dialog's test, so the queued responses of the existing tests are not consumed by it.
  - **A bug the tests caught:** the confirm dialog calls its cancel handler as it closes on confirm, which cleared the "forget the pack" choice before the one-time-code retry, so the retry would have put the pack back. The choice is now captured at confirm time and carried through the code prompt.
  - A plain `let cancelled` flag in the effect that loads packs is narrowed by the linter to "always false"; the flag is an object property, as an existing comment in that file already advises.
- **Verified:** `tsc`, ESLint and the platform-admin and locale tests: 239 tests (new: 5 picker, 8 reset with a pack, 1 list, 1 detail).
- **Not verified:** a browser. I could not sign in as the operator (its password was shown once), so no screen was looked at. Please open the New sandbox dialog and a pack sandbox's Reset once.
- **Not built:** the handover persona label (T10). It needs the worker to write the persona names to the handover store after the pack applies.
- **Process:** this was built on top of the backend PR's branch and rebuilt on a fresh branch off main once that merged, so the PR is not stacked. One `prettier --write` of a whole directory reformatted a CSS file I had not meant to touch; it was restored before the commit.
- **Rebuilt 2026-12-21 on current main** as a single cherry-picked commit (the old branch also carried the backend and a worker fix that landed as #1384 and #1396). The only conflict was `CHANGELOG.md`; the entry is now a fragment in `changelog.d/` (#1406). Re-run on the new base: the 16 platform-admin test files (217 tests) and the locale-completeness test pass, ESLint is clean on the changed files, and `tsc` reports the same 9 `@platform/line-items` errors it reports on a main checkout whose install predates that package, none in the touched files.
