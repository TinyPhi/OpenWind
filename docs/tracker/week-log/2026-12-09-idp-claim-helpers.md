# 2026-12-09 — identity provider claims read in one place (T1 of the identity requirements)

First step of `docs/specs/identity-provider-requirements.md` §T, which changes no behaviour: the roles and organisation claims were each parsed by hand in many places.

- **API (`packages/auth/src/claims.ts`):** `ROLES_CLAIM`, `ORG_ID_CLAIM`, `roleKeysFromClaims`, `orgIdFromClaims`; used by `jwks.ts` (platform-admin check, tenant context, platform-admin context), the missing-claims log line in `middleware.ts`, and the external-issuer org-claim list in `dual-identity.ts`. Exported from the package.
- **UI (`apps/admin-ui/src/lib/identity-claims.ts`):** `rolesFromProfile` replaces 14 hand-parsed reads (auth provider, layout, users, org directory, analytics, reporting, settings, callback, records, workflows, record detail). The three local `getRolesFromProfile` wrappers now delegate.
- **Edge case:** a roles claim that is not an object now reads as no roles; before, a string or array gave its keys. Not reachable from a well-formed token.
- **Tests:** 361 auth, 1339 admin-ui, 1601 API unit tests pass; the platform-admin, API-key and auth isolation tests (66) pass; typecheck and lint clean. Can it fail: making `roleKeysFromClaims` return nothing fails 7 auth tests.
- **Not done (T2):** the claim names and scope strings are still constants in code, not configuration. The browser's scope string in `authProvider.ts` and the notification service's audience scope are also still Zitadel's.
