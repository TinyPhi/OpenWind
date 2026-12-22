# 2026-12-22: WhatsApp alerts, re-review fixes for #1220

PR #1220 (issue #1228, ADR-025). Re-review by @PrabhuVijit at `ad3186f8` asked for B-1, N-1 and N-2.

## Done

- Merged `main`. Main's #1269 guard (#1421) is kept as it is. This branch's own copy was removed.
  The checks only this branch can run moved to `whatsapp-consent-exposure.isolation.test.ts`: the
  WhatsApp settings routes, the retention change and its audit entry, and the caller's own number
  on `/preferences/whatsapp`.
- **B-1.** Module install and uninstall (`module-service.ts`) and the sandbox core-module install
  (`sandbox-module-install.ts`) now write only `installed_modules`, with `jsonb_set`. Install and
  uninstall re-read the list under `FOR UPDATE`. Tests: `module-config-writes.isolation.test.ts`
  (api) and `sandbox-module-install-config.isolation.test.ts` (worker). Both failed before the fix:
  the withdrawn consent came back with its number.
- **N-1.** New `readOutboundNotificationsEnabled()` in `@platform/db` throws when the switch cannot
  be read. The alert flush and the summary use it, so a database error makes them retry instead of
  dropping alerts or skipping a slot. Other callers keep the fail-closed check.
- **N-2.** Settings shows "Turn off" whenever a consent is still stored, including after a policy
  change and with no number on the profile.
- **S-9.** `docs/local-setup.md`: change the policy text and version together.

## Verification

- typecheck: api, worker, admin-ui, db: PASS
- New tests failed before each fix and pass after it. The module, sandbox, exposure, alert flush,
  summary and Settings suites pass locally.
- Local note: on this Windows machine Vitest only runs from an upper-case `D:` path. From `d:` it
  fails with "Vitest failed to find the runner".
