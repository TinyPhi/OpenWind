# 2026-12-25 — service keys could not create tickets, sub-tickets or comments (#1558)

## Done

- Found in the review of #1555: its new real-Postgres test failed with `violates check constraint
"entity_instances_origin_all_or_nothing"`. The same code is on `main` since #1524. For a service caller, the
  third-party ticket, sub-ticket and comment routes set `origin_mechanism = 'api'` and the performer
  (`service:<id>`), but left `origin_oidc_client_id` NULL, because a service key has no OIDC client. Migration
  0091 needs all three origin columns or none, so each call returned a 500.
- Owner decision (2026-12-25): store the service's own identity, `service:<id>`, as the origin client. The three
  routes do that. The origin display (`resolve-origin-display.ts`) names the registered service for both the
  application and the performer, reads it tenant-filtered under `withTenantContext`, and never sends a service id
  to Zitadel. No migration.
- Spec `third-party-api-origin-tagging.md`: R8, the §V app-reference bullet, and §B B1.

## Why the tests missed it

- The unit tests mock the database. The one real-database service create (`service-keys-s5`, S8) called
  `createEntity` directly without origin columns, so it never reached the check.

## Verification

- New real-Postgres tests: a service creates a ticket, a sub-ticket (child and events) and a comment, each with
  both origin columns `service:<id>`; the display names the service, and another tenant's service is never named.
- New unit tests for the display helper. The api typecheck and eslint on the changed files are clean. Unit tests
  in `src/lib`, `src/routes/third-party` and `src/routes/entities`: 591 of 592 pass; the one failure is the
  Windows symlink case in `demo-packs.test.ts`, which this change does not touch.
- The isolation tests run in CI (this machine is Windows).

## Next

- #1555 merges `main` after this lands and keeps both service-key tests in `third-party-ticket-create.isolation.test.ts`.

## Review follow-up (re-review of `eaceef90`)

- G-1: filed #1562. A partner key whose `oidcClientId` starts with `service:` can show a registered service's name
  on its own records, within its tenant. Refusing that prefix changes the api-keys contract, so it waits for the
  owner there.
- G-2: the `origin_oidc_client_id` column comments in `entity-engine.ts` and `workflow-engine.ts` now say it holds
  `service:<id>` for a service key, and that a join to `api_keys` skips those rows.
- S-1: a unit test pins that `service:not-a-uuid` shows "Unknown application" with no database or Zitadel lookup.
  S-2: the single-row service lookup drops a null performer instead of passing an empty string.
- `pnpm typecheck` and `pnpm lint` are clean; the `resolve-origin-display` unit tests pass (5/5).
