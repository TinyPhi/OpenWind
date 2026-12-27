# ADR-032: Identity Provider Adapter — a Thin Layer Between OpenWind and Zitadel

**Status:** Accepted (owner, 2026-12-25: approval of the pull request is acceptance)
**Date:** 2026-12-25
**Deciders:** Project owner
**Tracking issue:** #1456 (number claimed there)
**Related to:** ADR-001 (multi-tenancy and erasure), ADR-012 (partner API, Decision 1), ADR-019 (reporting, Stage 2),
ADR-022 (sandboxing), ADR-029 (org directory)
**Supersedes:** —
**Superseded by:** —

---

## Context

### Problem

OpenWind signs people in through Zitadel and also manages Zitadel: it creates users and organisations, grants
roles, reads organisation metadata and deletes accounts on erasure. The owner decided on 2026-12-23 to keep Zitadel,
and to make OpenWind agnostic of it so a customer who asks for another OpenID Connect provider can be served. TinyPhi's own
choice stays Zitadel, and no replacement is planned.

Today the provider shows through in three places (read from `main` at 3b370b23, 2026-12-25):

- **Token claims.** `packages/auth/src/claims.ts` reads the organisation id from
  `urn:zitadel:iam:user:resourceowner:id` and roles from `urn:zitadel:iam:org:project:roles`. Partner keys already
  accept a second organisation claim name (`org_id`) for an external issuer (`packages/auth/src/dual-identity.ts`,
  `docs/specs/third-party-key-external-org-mapping.md`), which is the one existing step toward a neutral shape.
- **The management layer.** `packages/auth/src/zitadel-management.ts` holds the calls: create and delete users and
  organisations, grant roles, read and write organisation metadata, list machine keys. About 30 non-test source files in
  `apps/api`, `apps/worker` and the packages call it (17 import the module by name, the rest through the `@platform/auth`
  re-export; counted 2026-12-25 on `main`), from request-time lookups to the
  sandbox, erasure and identity-cleanup workers. The first build pull request lists every caller, so the slice plan has a
  fixed scope.
- **ADR text.** ADR-012, ADR-019 and ADR-022 name Zitadel in their decisions, and ADR-029 describes the org
  directory's metadata keys as edited in Zitadel. ADR-001 names no provider.

The org directory has already done this once. `packages/org-directory/src/zitadel-importer.ts` implements an
`OrgSourceImporter`, and ADR-029 says replacing Zitadel there "means adding an implementation".

### Options

|             | A. Leave as it is                                                               | B. A thin adapter in `packages/auth`, Zitadel as the implementation | C. Move to another provider                                         |
| ----------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| In one line | Every caller imports the Zitadel functions                                      | Callers use one interface; Zitadel sits behind it                   | Replace Zitadel                                                     |
| Cost        | A customer who needs another provider means changing the ~30 files that call it | A migration of the callers, in slices, with no behaviour change     | A migration and a new provider to run; the owner decided against it |

## Decision

### Decision 1 — one interface in `packages/auth`, Zitadel behind it

Callers use a provider-neutral interface with five groups of operations: **verify** (check a token, introspect an
opaque or revoked one, check the per-application audience of a partner key), **roles** (list, read, find the holders
of a role, grant), **users** (create, find, list an organisation's users, delete), **organisations** (create, delete,
read and write the org-chart metadata) and **service keys** (list machine keys and their expiry). The interface also
owns dropping cached user lookups. The Zitadel code moves behind it unchanged.

Org-chart metadata is implemented once, in the adapter. `OrgSourceImporter` (ADR-029) stays the org directory's own
boundary, since it also serves sources other than a provider, and the Zitadel importer calls the adapter for its reads.

The interface lives inside `packages/auth` (owner, 2026-12-25). Callers already import it, and `org-directory`
already depends on it, so the dependency rule in `CLAUDE.md` needs no new row.

**Outside the interface:** the browser sign-in flow (`apps/admin-ui/src/authProvider.ts`), platform-admin MFA
(`packages/auth/src/platform-admin-mfa.ts`, an OpenWind-owned one-time code per ADR-022) and Zitadel's own deployment
files.

### Decision 2 — a neutral identity shape

Verification returns the subject, the organisation id, the roles for that organisation and the audience, and also
the three things the code reads today beside them: the **email**, the **display name** (with the same fallbacks to the
given and family name, the email and the subject that `jwks.ts` and `dual-identity.ts` apply), and the
**authentication methods** (what `hasMfaFactor` reads from `amr`; dormant now, and kept so an MFA method can be wired
back in). Audit attribution, notifications and the erasure email match use the email and display name. The mapping from a provider's claims to that shape is the adapter's job. Callers, workflow guards and
department roles read only the shape. The partner-key organisation claim list in `dual-identity.ts` becomes part of
this mapping.

### Decision 3 — two stages

- **Stage 1 (what this ADR builds):** the interface, the Zitadel adapter, and **contract tests** that any adapter
  must pass. The contract tests are the definition of "an adapter". They include at least these negative cases, so an
  adapter cannot pass while accepting what Zitadel's rejects: an expired token, a wrong issuer, a wrong audience, a
  token that introspection reports revoked or inactive, an unsigned or wrongly signed token, and a token from another
  organisation. They also feed both claim shapes through the same workflow guards.
- **Stage 2 (on a trigger):** a generic OpenID Connect adapter, built only when a customer cannot federate into
  Zitadel (Decision 4). It has no management API, so it needs Decision 5 before it can exist. A second adapter that
  nobody uses rots, which is why it waits for a customer.

### Decision 4 — a customer's own sign-in goes by federation first

A customer who brings their own single sign-on is served by federating it into Zitadel. Tokens keep today's shape,
so every guard, role check and erasure path works unchanged. A different provider behind the adapter is the Stage 2
route, for the customer who will not run through a Zitadel they do not control.

### Decision 5 — what an adapter may decline

- **Erasure and purge fail closed.** They depend on deleting the person's provider account (ADR-001 MT-01, 30 days).
  In practice an adapter must support deletion, because every tenant with users holds personal data.
- **Sandbox user creation may be skipped** when the adapter cannot do it, with a logged outstanding item. The
  existing pattern is `pnpm identity:outstanding` (`apps/worker/src/identity-cleanup/identity-cleanup.ts`).

An adapter declares which operations it supports, and the contract tests check the declaration.

### Decision 6 — configuration

The `ZITADEL_*` settings stay for the Zitadel adapter. One neutral setting selects the adapter, read through
`@platform/config`. No new `process.env` read is added. The setting's name is chosen in the build pull request. An unknown or missing value fails startup through
`@platform/config`'s validation, with no silent fallback to Zitadel or to a permissive adapter.

> **Note (2026-12-26, owner decision, [review on #1645](https://github.com/TinyPhi/OpenWind/pull/1645#pullrequestreview-6511778316); summarised in a
> [comment](https://github.com/TinyPhi/OpenWind/pull/1645#issuecomment-8090516426)).** The
> setting is named `IDENTITY_PROVIDER`. It has an explicit default of `zitadel`, written in the schema, so an existing deployment keeps
> working at upgrade without a new setting. This is a deliberate exception to "a missing value fails startup": the default is declared in
> `@platform/config`, not a fallback in code. An unknown value (an empty string, `oidc`, `Zitadel`) still fails startup, and a test pins
> that. Each later adapter adds its value to the allowed list in the pull request that adds the adapter.

### Decision 7 — migration in slices, no behaviour change

Callers move in this order: verify, roles, users, organisations, service keys. Each slice is its own pull request, with
the existing auth and isolation tests unchanged. The pull requests that move a caller add a one-line note to ADR-012
(Decision 1), ADR-019 (Stage 2), ADR-022 and ADR-029 where each names Zitadel; this ADR does not edit them.

## Consequences

- A customer who needs another provider has a defined route: federation first, a generic adapter on the Stage 2
  trigger.
- The contract tests give a second adapter a pass or fail, and give the role-claim mapping one place where both
  claim shapes go through the same guards.
- Under federation, erasing a person deletes their Zitadel account, but not their account in the customer's own identity
  provider. That is correct and outside OpenWind's control. The erasure documentation must say so before federation is offered
  to a customer; no runbook mentions federation today.
- Stage 1 changes no behaviour and no schema. Its cost is the migration of the callers (about 30 files today).
- The `api_keys` field that holds the partner application's Zitadel client id (ADR-012) keeps its name until Stage 2.

## Risks

- **Erasure.** A provider that cannot delete accounts leaves personal data outside OpenWind's control. Decision 5
  closes this by refusing it.
- **Authorization.** The role mapping feeds workflow guards and department roles. A wrong neutral mapping is an
  authorization bug, so the contract tests feed both claim shapes through the same guards.
- **A second adapter that is never exercised rots.** Stage 2 therefore waits for a customer.

## Alternatives rejected

- **A (leave as it is).** Every new provider means touching every importer of the management module and several ADRs.
- **A new package for the interface.** Cleaner on paper, but every caller changes its import and the dependency rule
  needs a new line, for the same behaviour (owner, 2026-12-25).
- **C (move to another provider).** Out of scope; the owner decided on 2026-12-23 to keep Zitadel.

## Open questions

- **Q1: the name of the neutral setting and of the interface's functions.** Owner: the project owner. Closed in the
  first build pull request.
- **Q2: renaming the `api_keys` Zitadel client id field (ADR-012).** Owner: the project owner. Trigger: Stage 2
  starts, because only then does a second provider's client id need a home.
- **Q3: the Stage 2 trigger.** Owner: the project owner. Trigger: a customer who cannot federate into Zitadel asks
  for another provider. Nothing is built before that.

## Not covered

- Choosing or moving to another provider. The simpler-alternative exploration stays outside this ADR.
- The browser sign-in flow and platform-admin MFA.
