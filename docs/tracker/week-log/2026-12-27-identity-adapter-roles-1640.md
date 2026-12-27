## 2026-12-27 — identity adapter S2: roles (#1640)

### Done

- The role functions `@platform/auth` exports now call the selected provider's `roles` group
  (`identity-provider/roles.ts`). Callers and their tests are unchanged.

### Not covered

- The two items pulled in from #1339 need a live Zitadel: the `ListAuthorizations` filters and a `--grant-roles` run.
