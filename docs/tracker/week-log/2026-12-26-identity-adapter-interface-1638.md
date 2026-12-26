# 2026-12-26 — identity provider adapter, slice S0 (#1638, ADR-032)

**Track:** ADR-032 build (tracker #1637). Stage 1, slice S0: the interface, the Zitadel adapter and the contract tests. No caller moves.

## Done

- `packages/auth/src/identity-provider/`: `IdentityProvider` with the five groups (verify, roles, users, organisations, service keys), a neutral
  `VerifiedIdentity` (subject, organisation id, roles, audience, email, display name, authentication methods), a capability declaration and
  `missingForErasure` (an adapter that cannot delete accounts or organisations is refused for a tenant holding personal data).
- The Zitadel adapter delegates to the existing code unchanged; its claim mapping reads Zitadel's resource-owner claim, or the one claim name it is told
  to (the partner shape), and never searches several names.
- Contract suite (`contract-suite.ts`, plain `node:assert` so any runner can use it). Run against the Zitadel adapter with **real signatures** (a
  throwaway key; only the key-set fetch and the introspection call are replaced): expired, wrong issuer, wrong audience, caller audience, unsigned,
  wrongly signed, revoked or inactive, another organisation's token reported as that organisation, both claim shapes to one identity, the display-name
  fallbacks, the capability declaration and the erasure requirement. A deliberately permissive adapter fails exactly the seven checks that exist to catch it.
- `IDENTITY_PROVIDER` in `@platform/config`: `z.enum(["zitadel"]).default("zitadel")`; an unknown value fails startup.

## Verified

- Auth package: 19 files, 411 tests (15 new); config: 154 tests (2 new); `pnpm typecheck` and `pnpm lint` 54/54. No existing test edited.

## Not done, stated on purpose

- The contract does not cover `verify.tokenForIssuer` (an external issuer needs OpenID discovery and the SSRF guard) or the management operations beyond their
  declaration; S1 adds the first when that caller moves, and the existing management tests cover the second.
- "Both claim shapes through the same workflow guards": the workflow engine is not importable from `packages/auth`, so the contract proves both shapes give the
  same neutral identity (roles and organisation), which is what the guards read, not the guard code itself.
- Decision for the owner: ADR-032 Decision 6 says a missing setting fails startup. I used an explicit default of `zitadel` so no existing deployment breaks; the PR says so.
