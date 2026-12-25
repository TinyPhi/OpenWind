# GH #1473 — Confirm before re-enabling a service revives its keys (G-3)

- **Date:** 2026-12-25
- **Branch:** `fix/PLAT-1473-reenable-service-confirm`
- **Scope:** the fourth follow-up after PR 3 (#1525) on #1473: `PATCH /api-keys/services/:id` re-enable guard.

## Changes

- `apps/api/src/routes/api-keys/registered-services.ts`: the PATCH reads the service row `FOR UPDATE`. When it moves a
  disabled service to `active`, it counts the service's live keys (same `tenant_id` and `service_id`, `revoked_at` null,
  not expired: the same predicates as the auth lookup in `packages/auth/src/dual-identity.ts`). With any live key and
  no `confirmReactivateKeys: true`, it returns `409 REACTIVATION_CONFIRMATION_REQUIRED` with `keyCount` and writes
  nothing. A re-enable returns `reactivatedKeyCount` and records it in the audit entry's metadata.
- Chose confirmation over only returning the count: a count in the response arrives after the keys already work again,
  so it cannot stop the accidental revival the follow-up is about. Mint and rotate refuse a disabled service, so the
  count cannot grow while the service is disabled.
- Unit tests in `registered-services.test.ts` (409 without and with `false`, 200 with confirmation and the audited
  count, zero keys, `active` to `active`, rename, cross-tenant 404). New isolation test
  `apps/api/tests/isolation/registered-services-reenable.isolation.test.ts` (revoked and expired keys not counted,
  another tenant's id 404 even with confirmation, another tenant's keys never counted). Kept in its own file because
  open PR #1536 edits `registered-services-routes.isolation.test.ts`.
- `docs/runbooks/service-api-keys.md`: re-enable procedure. Changelog fragment
  `changelog.d/2026-12-25-registered-service-reenable-confirm.md` (API contract change).

### Review follow-ups (#1556)

- **S-1:** the 409 also lists the live keys (`id`, `name`, `lastUsedAt`, most recently used first, capped at 50;
  `keyCount` stays exact), so the admin can see which keys would come back without another call.
- **S-2:** dropped the no-op `.limit(1)` on the `count(*)` query.
- **S-3:** no admin-ui screen calls this route yet; noted on the PR for when one does.

## Verification

- `pnpm typecheck`, `pnpm lint`, `pnpm test`: see the PR.
- Isolation tests could not run locally (the worktree has no database credentials); CI runs them.
