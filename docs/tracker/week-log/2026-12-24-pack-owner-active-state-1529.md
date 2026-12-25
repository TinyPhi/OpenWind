## 2026-12-24 — solution-pack owner must be an active Zitadel user (#1529)

**Session type:** Fix
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1529-inactive-pack-owner`

Found in the security review of #1527 (finding 5): `readUserRoles` builds roles from grants and never looks at
the user's state, so `assertOwnerIsTenantAdmin` accepted a departed admin whose account was deactivated, not deleted.

### Decided

- **The narrow fix** from the issue: the owner check also reads the user's state. `readUserRoles` keeps its
  behaviour, so the project-role check, WhatsApp membership and `rolesByUserId` are untouched.
- **A new `readUserState` instead of reusing `getUserById`.** `getUserById` returns no state, is cached, and
  returns `null` both for "not found" and for a failed read, so it cannot fail closed.

### Done

- `readUserState` in `packages/auth`, with unit tests for each state, no cache, 404, 5xx/429/403, a missing
  state, a request error and an empty id.
- `assertOwnerIsTenantAdmin` refuses a deactivated, locked or unknown owner, and refuses when the state cannot be
  read. Unit tests in `solution-apply.test.ts`; the two solution-pack isolation tests mock the new call.

### Good to know

- On Windows, `loader.test.ts` and `demo-packs.test.ts` fail on path separators and symbolic links on `main` too.
  The DB-backed suites ran in CI, not locally.
