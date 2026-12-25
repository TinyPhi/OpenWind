# 2026-12-25 — Erase a personal partner contact email (#1561)

**Track:** 3A (third-party API, ADR-012; follow-up to #1554 / G-1 on #1473).
**Decision:** erase, as #1554 does (user, 2026-12-25).

## Done

- `eraseUserFromTenant` redacts `api_keys.application_contact_email` to `[REDACTED]` where it equals the erased
  member's address (`lower(btrim())`, tenant-scoped), on every key including revoked and expired ones, because
  rotation copies the column forward. It returns the key ids as `redactedPartnerContacts`.
- The erasure route writes one `api_key` `updated` audit entry per key with `reason: "contact_email_erased"`.
- The user data export already leaves `api_keys` out; the runbook and `docs/third-party-api-design.md` now say so
  and that a partner contact should be a role mailbox.
- Tests: a route unit test for the audit entries; an isolation test with a matching action-scoped key, a
  different-case key, a revoked key, a role mailbox and another tenant's key, plus a rotation through the real
  route that keeps `[REDACTED]`.

## Found while building

- `pnpm typecheck` in `apps/api` covers `src` only, so isolation tests are not type-checked. The new test was
  checked with a one-off config; `api-key-rotate.isolation.test.ts` builds an auth context without `displayName`,
  which would not type-check.

## Not done

- The isolation test was not run against a local Postgres in this session; CI's isolation job is the check.
