# 2026-12-04 — Schedule minimum interval: operability follow-ups, part A (#1208)

Follow-ups from the #1202 review (ADR-017 Decision A2), agreed as non-blocking on 2026-11-30. This is part A: items 2 to 4
of #1208. Item 1 (moving `rules:below-floor` out of `@platform/scheduler`) is left for its own change because the script
reads across tenants as the BYPASSRLS `schedule_sweeper` role and so needs a `/security-review`.

## Done

- **Warn once (item 2).** The live thinning warning is logged once per tenant, rule and cron expression per worker
  process, with the set capped at 10,000 keys so a large fleet cannot grow it for ever. The counter still counts every
  thinned fire. The catch-up warning is unchanged: it only fires on a real catch-up.
- **Paused rules (item 3).** `findRulesBelowFloor` carries an optional `status` through; the script selects it and prints it
  as the last column (`formatBelowFloorLine`, now unit-tested).
- **Metric note (item 4).** Comment on `scheduleFiresThinnedTotal`: `floor_minutes` stays config-derived, never per tenant.
- Tests: tick worker (two thinned fires of one rule give two counts and one warning; a second rule and an edited cron warn
  again), scheduler (status carried through, line format with and without status, unparseable marker).
- Runbook and CHANGELOG updated.

- **Review fixes (PR #1223).** At the 10,000-key cap the oldest key is dropped, not the whole set, so a full fleet does not
  re-warn for every thinned rule at once (`firstSighting`, tested with a small cap). `clearThinnedWarningMemory` is marked
  test-only. The runbook says the limit is per worker process, so replicas each warn once.

## Left alone

- Item 1 of #1208 (script placement). Open, so #1208 stays open.
- The warning memory is per process, so a restart or a second worker replica warns once more; that was the issue's own
  wording ("per rule per process (or per day)").

## Verification notes

- The local `platform_test` database has password drift, so DB-backed tests are run on a fresh migrated database.
- `packages/scheduler/dist` must be rebuilt after changing the package (`pnpm build` in it) or the worker and API tests
  see the old exports.
