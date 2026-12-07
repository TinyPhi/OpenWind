# 2026-12-07 — Move the below-floor rule listing out of @platform/scheduler (#1208, item 1)

Item 1 of #1208 (R2-G1 from the #1202 review). Items 2 to 4 merged in #1223.

## Done

- `packages/scheduler/src/list-rules-below-floor.ts` moved to `scripts/list-rules-below-floor.ts`. It imports `findRulesBelowFloor`,
  `formatBelowFloorLine` and `parseFloorArgs` from `@platform/scheduler`; the query, the role switch and the output are unchanged.
- `@platform/scheduler` lost its `postgres` dependency and its `rules:below-floor` script. The root package gained the script
  (`pnpm rules:below-floor`) and `@platform/scheduler` and `postgres` as dev dependencies. The lockfile change is those two importers only.
- The runbook has the new command, says to build the scheduler first, and says the script needs a checkout with dev dependencies (`tsx` is
  not in the runtime images).

- `/security-review` found nothing blocking. Two optional points taken: the transaction is `READ ONLY` (checked against a throwaway Postgres: an UPDATE as `schedule_sweeper` inside it is refused), and the runbook says the output is cross-tenant customer data.
- The script imports `@platform/scheduler/rules-below-floor.js` (a new `exports` subpath, as `@platform/telemetry` does), not the package index: the index pulls in `@platform/config`, which parses every app env var at import and would have broken "needs only `DATABASE_URL`".

## Left alone

- The script still opens its own `postgres` connection and runs `SET LOCAL ROLE schedule_sweeper` (BYPASSRLS). That is its job; the change is
  where it lives, so `/security-review` scoping finds it under `scripts/`.
- The tracker's #1208 and 3F rows still say the script move is open. They are edited after #1235 merges, because it rewrites the same rows.
