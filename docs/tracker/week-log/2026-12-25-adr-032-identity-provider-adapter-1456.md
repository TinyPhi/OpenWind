# 2026-12-25 — ADR-032, identity provider adapter (#1456)

**Track:** none (platform; auth).
**Decision:** owner, 2026-12-23 (keep Zitadel, make OpenWind agnostic of it) and 2026-12-25 (interface in `packages/auth`; Zitadel adapter and
contract tests first, a generic OpenID Connect adapter on a trigger; erasure fails closed; the other four defaults accepted as written).

## Done

- ADR-032 added as Proposed. The owner's approval of the pull request is its acceptance. It puts the Zitadel calls behind one
  interface in `packages/auth`, defines a neutral identity shape, stages the work (Zitadel adapter and contract tests
  now, a generic OIDC adapter on a trigger), says a customer's own sign-in goes by federation into Zitadel first, and
  sets what an adapter may decline: erasure and purge fail closed, sandbox user creation may be skipped with a logged item.
- The ADR index gains the ADR-032 row and the "Identity provider direction" waiting row points to it.

## Verified

- About 30 non-test source files in `apps/api`, `apps/worker` and the packages call the management layer: 17 import the module by name and the rest go through the `@platform/auth` re-export (counted on `main`, e4a089d1, in the review on #1573). The first build pull request lists every caller.
- The role and organisation claims, the second organisation claim name for partner keys, and the org directory's importer
  boundary were read in `packages/auth/src/claims.ts`, `packages/auth/src/dual-identity.ts` and
  `packages/org-directory/src/zitadel-importer.ts`.

## Not done

- No code moves in this pull request. The callers move in slices after acceptance, each its own pull request.
- The one-line notes in ADR-012, ADR-019, ADR-022 and ADR-029 are added by the slices that move their callers.
