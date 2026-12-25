## 2026-12-25 — the audit log can be filtered by `actorType=service` (#1576)

**Session type:** Bug fix
**PR:** the one that closes #1576
**Branch:** `fix/PLAT-1576-audit-actor-type-filter`

### Done

- `GET /admin/audit?actorType=service` was a 400: the route had its own list of actor types, without the
  `service` type added in #1473. The list is now `ALL_AUDIT_ACTOR_TYPES` in `@platform/audit`.
  `AuditActorType`, the route's filter and both places in the OpenAPI spec are derived from it.

### Good to know

- Calls made with a person's key are stored as `api_key`, and so are some older rows for service keys (#1555).
  The route takes one `actorType`, so finding all key activity takes two requests.
