## 2026-12-27 — "false" in a query string means false

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-query-booleans`

- `includeRevoked` on `GET /api-keys` and `includeDeleted` on `GET /admin/schedule-rules` used
  `z.coerce.boolean()`, which reads any non-empty text as true. `?includeRevoked=false` listed revoked keys.
- Both now accept only `true` and `false`, the way `GET /entities` does. These were the last two uses of
  `z.coerce.boolean()` in the repository.

**Behaviour to know:** another value, such as `1`, was read as true and now answers 400. The admin screens send
`true` or leave the parameter out.
