# 2026-12-09 — Partner responses state when the API key expires (ADR-012 OQ-1, spec R12)

The owner chose to build the `X-API-Key-Expires-At` header that ADR-012 and the Phase A spec promised but that was never built (the email and banner for the same problem are #1286 and #1284). It is the other half of closing ADR-012 OQ-1.

## Done

- **Migration 0174** recreates `resolve_api_key_by_hash` to return `expires_at` as a fifth column. A function's return type cannot change in place, so it is dropped and created again with the same `SECURITY DEFINER`, `search_path`, revoked and expired filtering, and grants (not executable by PUBLIC, `app_user` can execute). `key_hash` is still never returned. A new column on the end is harmless to code that does not read it, so the migration and the code can ship in either order.
- **Middleware (`packages/auth`):** `resolveApiKey` returns the expiry with the auth context, and the header is set right before the request runs, after the key, the tenant status, the IP allowlist, the tenant rate limit and the key rate limit have all passed. A key with no expiry, or a lookup that returned none, sets nothing.
- Format: ISO 8601 UTC (`toISOString()`), whether the driver hands back a `Date` or text.
- Spec R12 now says it is built.

## Tests

- 11 unit tests: the header (from a `Date` and from text), no header for no expiry, a missing column or junk, and none on an unknown key, a failed argon2 check, a suspended tenant, an IP block, a rate limit, or a user-token request.
- 5 real-database tests through `requireAuth`: the function returns the expiry (and null for a key that never expires), exactly the documented columns and never `key_hash`, grants unchanged; a key with an expiry gets the exact header, a key without one gets none, and an unknown, revoked or expired key gets 401 with no header.
- With the header set before the checks instead of after, 3 unit tests fail (suspended tenant, IP block, rate limit); restored byte-identical.

## Security review (inline; this touches API-key authentication)

- Disclosure is only of a key's own expiry to the holder of that key, after full authentication. Nothing is learned about a key that did not authenticate (same 401 body, no header) and nothing about another tenant.
- The function change keeps every property the earlier migrations established: tenant lookup by hash only, revoked and expired keys resolve to nothing, no `key_hash`, no PUBLIC execute. The query adds a column and aliases the table; filters are unchanged and tested.
- No new route, table or secret.

## For the owner

- ADR-012 OQ-1 can be marked resolved once #1286 and this merge: the email and banner (#1286, #1284) and the header.
- Migration number: this is 0174 like #1286 and #1289. Whichever merges second renumbers; the journal test catches a mistake.
