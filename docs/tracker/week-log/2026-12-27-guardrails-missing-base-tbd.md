## 2026-12-27 — the contribution guardrails stop when they cannot see the change

**Session type:** bug fix
**PR:** to be raised
**Branch:** fix/PLAT-TBD-guardrails-missing-base
**Issue:** to be filed

`check-contribution-guardrails.sh` has no `set -e`. When git could not find the base commit, both file lists were empty,
every check passed on an empty list, and the script printed PASS.

- It now stops with an error when either `git diff` fails.
- `scripts/lib/contribution-guardrails.test.ts` covers a missing base (fails on the old script) and an unchanged branch.
