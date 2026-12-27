## 2026-12-27 — sign-in calls moved to the identity adapter (#1639, ADR-032 slice 1)

### Done

- Sign-in, platform-admin sign-in, token introspection, the notifications websocket and acting-person verification call `getIdentityProvider()`.
- `VerifiedIdentity` carries `issuedAt`; `organisationClaim` can name several claims in order; `tokenForAudience` takes the mapping options.
- The claim mapping moved to `identity-provider/zitadel-claims.ts`, so `jwks.ts` builds contexts from the neutral shape.
- Test edits are mocks and setup only; new tests cover the two additions.

### One difference

A signed token with no `sub` is now refused as an invalid token (401). Before, a tenant route answered 401 "Missing required claims" and a platform route 403. Zitadel always sends `sub`.

### Not moved

The userinfo lookup stays in `middleware.ts`; the adapter has no such operation. Roles, users, organisations and service keys are slices S2 to S5.
