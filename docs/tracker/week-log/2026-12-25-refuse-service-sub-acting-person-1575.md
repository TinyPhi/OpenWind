# 2026-12-25 — refuse a `service:` sub in a partner acting-person token (#1575)

**Track:** 3A (partner API); found by the `/security-review` of #1574. Severity low: one tenant, and only a partner that runs its own IdP.

## Done

- `requireActingPerson` (`packages/auth/src/dual-identity.ts`) returns the usual 401 when the verified token's `sub` starts with `service:`
  (case-insensitive, leading whitespace ignored, as in the key route). Only the service-key branch produces a `service:` identity.
- The prefix is one constant used by both the check and the service identity.

## Verified

- Unit: five spellings are refused, the external-issuer path too, the 401 body equals the body of any other failure (spec R14), and a `sub`
  that only contains `service:` later in the string still passes. All six new cases fail without the fix.
- Isolation, against real Postgres: a `service:` sub on an external-issuer key never reaches the handler (fails without the fix).
- `packages/auth`: 401 tests pass, tsc clean, eslint clean.

## Not done

- No migration and no data change. Whether any partner sends such a `sub` today was not checked beyond the repository.
