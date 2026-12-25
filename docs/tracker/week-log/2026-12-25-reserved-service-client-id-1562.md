# 2026-12-25 — a partner key can no longer pose as a registered service (#1562)

**Track:** 3A (service keys, ADR-012 Amendment 1). **Decision:** owner, 2026-12-25, "Fix #1562": refusing the prefix is accepted as an api-keys contract change.

## Done

- `POST /api-keys` refuses an `oidcClientId` starting with `service:` (case-insensitive, after trimming) with `422 VALIDATION_ERROR`, before any write. `create.ts` is the only route that sets the client id: update does not allow it, and rotate and emergency rotate copy it.
- Unit tests in `create.test.ts`: four reserved forms are refused with nothing inserted, and a client id that only contains `service:` later on is still accepted.
- New isolation test `api-key-reserved-service-prefix.isolation.test.ts`: in a tenant with a registered service, minting a partner key as `service:<that service's id>` is refused and stores no row, and an ordinary client id still mints.
- The service keys runbook gives a read-only query that lists any existing key with the prefix, and says what to do with one.

## Not done

- Rotation is unchanged, so a key minted with the prefix before this fix keeps it. Run the runbook query on each deployment.
- `/security-review` found nothing blocking. Outside this diff, it found one low-severity follow-up: a partner with its own IdP (`externalIssuer`) can send a person token whose `sub` starts with `service:`. In list views, the performer on that partner's record can then show as a registered service's name (`dual-identity.ts`, `toOriginDisplay` in `resolve-origin-display.ts`). It needs its own issue.
