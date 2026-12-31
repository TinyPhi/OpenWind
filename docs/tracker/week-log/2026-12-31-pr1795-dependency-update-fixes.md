# 2026-12-31: fixes for the dependency update in PR 1795

- cron-parser 5.12 refuses text over 1024 characters, padding included. The scheduler accepted a padded expression (the database constraint trims first), so every parse in `packages/scheduler/src/cron.ts` now trims spaces before it calls the library. A test covers all the callers.
- typescript-eslint moved from 8.59 to 8.77 and is stricter. CI showed one error because lint stops at the first failing package; the full list was three optional-chain errors, one unused directive and 94 type-only `React` imports in admin-ui. All are fixed with no change in behaviour.
- `auditAccessChange` keeps its null check on `before`: a plain optional chain on both sides would treat two missing entries as unchanged and write no audit entry.
