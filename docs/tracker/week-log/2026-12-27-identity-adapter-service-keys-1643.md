# 2026-12-27 — identity adapter S5: service keys, and the adapter as the only way in (#1643)

- `listMachineKeys` goes through the identity provider, so the key expiry check does too.
- `apps/api/src/lib/identity-boundary.architecture.test.ts` fails when any other file takes a value from
  `zitadel-management`, or the package index re-exports a raw provider call.
- The adapter now looks the management functions up when called, so a test that mocks the module names
  only what it calls. One test needed `IDENTITY_PROVIDER` in its mocked config (setup only).
- The `packages/auth` line in `CLAUDE.md` names the adapter (owner agreed).
- Kept: `apps/api/src/lib/zitadel-management.ts`, a pass-through that about 25 tests mock. Removing it
  means editing those mocks and no assertion.
