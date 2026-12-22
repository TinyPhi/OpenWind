# 2026-12-21 — CI runs the ADR reference check (#1302)

- **Why:** `pnpm check-adr-references` fails on a dead path or migration name in `docs/decisions/` and on a stale or unused allow-list entry, but nothing ran it, so a regression showed only when someone ran it by hand. The other half of #1302, `test:scripts`, shipped in #1405.
- **Change:** one step in the `Quality gates` job of `ci.yml`, after the scripts tests, and the same command in the local `ci` script so the two stay in step. It reads `docs/` and the allow-list only, so it needs no build and no new permission, secret or action.
- **Checked:** the check passes on main (29 ADRs, 4 allow-listed). With a bogus allow-list entry added it exits 1 and says to remove it; restored afterwards. The dead-path half is covered by the checker's own unit tests, which `test:scripts` already runs in CI.
- **Authorisation:** editing `.github/workflows/` is off-limits to the agent unless the owner asks for it; the owner asked for the #1302 remainder explicitly on 2026-12-21. Code-owner review applies.
