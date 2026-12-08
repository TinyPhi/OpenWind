# 2026-12-03 — Schedule rules: next-fires preview and archived-rule order (#1207)

Two non-blocking findings from the #1202 review (ADR-017 Decision A2, the minimum fire interval), agreed on 2026-11-30.

## Done

- **Preview thinned to the floor.** `getNextFires` in `@platform/scheduler` takes an optional `minIntervalMinutes`
  (default 1, the old output). Each fire after the first is searched from `fireSearchStart`, the same step the tick uses,
  so the two cannot drift. `GET /admin/schedule-rules/:id/next-fires` passes `SCHEDULE_MIN_INTERVAL_MINUTES`. The response
  shape is unchanged.
- **Review fix (PR #1221, M1).** The first version listed fires from "now", so for a sub-floor rule every listed fire could be
  out of step with the tick, which phases from the stored `next_fire_at`. An active rule's list now starts at its stored next
  fire and is phased from it; a paused rule is listed from now (a resume computes from now). Tests use a stored fire that is
  not "now plus one cron step".
- **Archived rule before the floor.** In `PATCH /admin/schedule-rules/:id`, an archived rule given a `status` now answers
  `archived_terminal` (409) before `cronExpr` is checked against the floor (422).
- Tests: scheduler (a 5-minute cron under a 60-minute floor lists 60-minute gaps; a rule at the floor is unchanged; a list
  across a DST change keeps real-time gaps and its own wall clock) and API route (the preview passes the configured floor;
  an archived rule with a sub-floor `cronExpr` gets 409). Both route tests fail on the old code.
- Runbook `schedule-min-interval.md` ("Limits") and CHANGELOG updated.

## Left alone

- A PATCH that sends only `cronExpr` to an archived rule (no `status`) is not refused today and still is not; the issue
  does not ask for it.
- The preview does not say that a rule is being thinned. The issue allowed that as an alternative (a `thinnedToMinutes`
  field); not taken, to keep the response contract unchanged.
- The `local` field of each fire renders in UTC, not in the rule's timezone, despite the comment in `getNextFires`
  (`CronDate.toISOString()` returns UTC). Existing behaviour, not part of #1207; filed as #1227.

## Verification notes

- The local `platform_test` database has password drift, so DB-backed tests were run on a fresh migrated database
  (`pnpm test:isolation`: green). `pnpm test` had one 5 s timeout in `oncall-rotation-worker.isolation.test.ts` under heavy
  machine load; it passes alone and on the isolation run.
- `packages/scheduler/dist` was stale (it lacked `CronIntervalTooShortError`) and made 16 route tests fail on unmodified
  `main` until `pnpm build` was run in the package.
