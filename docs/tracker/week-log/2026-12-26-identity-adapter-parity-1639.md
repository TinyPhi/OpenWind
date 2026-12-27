## 2026-12-26 — ADR-032 slice S1 preparation (#1639)

### Done

- The Zitadel adapter now keeps an empty `name` or `email` claim in `displayName`, as the context
  extractors in `jwks.ts` do. Nothing calls the adapter yet, so runtime behaviour is unchanged.
- A parity test compares the adapter's mapping with `extractPlatformAdminContext`.
- A test pins the admin UI's roles claim name to the server's.

### Open

- Moving the callers is waiting on two decisions, written up on #1639.
