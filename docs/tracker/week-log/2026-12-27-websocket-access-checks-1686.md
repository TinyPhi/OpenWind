## 2026-12-27 — access checks on the notification websocket (#1686)

### Done

- `tenantAccessRefusal` in `@platform/auth` applies the status, trial and IP allowlist gates; `clientIpFrom` is
  shared with `requireAuth`. The upgrade handler calls both, refuses a platform operator and closes at token expiry.
- `VerifiedIdentity` carries `expiresAt`.
- Room cap counts subscriptions still being checked; a socket closed during a check is not added.

- The security review found two older crashes in the handler (a path that is not a URL; a reset during the checks) and
  a repeated-id way past the room cap; all fixed.

### Not covered

- The upgrade has no rate limit. A deployment's proxy must set `X-Real-IP` on `/ws` as it does on `/api`.

- A tenant suspended after a connection opens keeps it until the token expires.
