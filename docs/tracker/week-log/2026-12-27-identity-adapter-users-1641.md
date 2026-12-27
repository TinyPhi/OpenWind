## 2026-12-27 — identity adapter S3: users (#1641)

### Done

- The user functions `@platform/auth` exports now call the selected provider's `users` group
  (`identity-provider/users.ts`). A provider without `users.delete` answers "not removed".
