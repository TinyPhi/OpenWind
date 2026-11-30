# 2026-11-30 — minimum fire interval for schedule rules (#1044, ADR-017 Decision A2)

Implements Decision A2 of the ADR-017 addendum proposed in #1201: a floor under how often a schedule
rule may fire, default 60 minutes. The execution-log row is the cheap part of a fire; the ticket it
creates is the cost, and sweeping the log would not have touched that.

## Done

- `SCHEDULE_MIN_INTERVAL_MINUTES` (`@platform/config`, 1 to 1380, default 60).
- `packages/scheduler`: `minimumFireGapMs` (the closest gap over the next 200 fires or 400 days, so an
  irregular expression such as `0,5 * * * *` is caught), `assertMinFireInterval`
  (`CronIntervalTooShortError`, code `CRON_INTERVAL_TOO_SHORT`) and `fireSearchStart`.
- `POST` and `PATCH` (when `cronExpr` changes) `/admin/schedule-rules` answer `422` on `cronExpr`.
- The tick thins every rule to the floor (`max(tick time, slot + floor − 1 ms)`), and the catch-up
  window thins missed fires the same way. Existing rules below the floor are thinned, not paused.
- Tests: unit (gaps, DST, sparse crons, the clamp arithmetic), route (POST and PATCH), config bounds,
  and real Postgres: a per-minute rule is pushed out by the floor, a 3-hour catch-up window is a few
  fires not the cap, and a 1-minute floor behaves as before. The two clamp tests fail without the
  worker change.

## Found while fixing

- The clamp bounds scheduled slots, not wall-clock fires: a late tick can still run two slots closer
  together in real time. Catch-up already caps that burst at `SCHEDULE_CATCH_UP_MAX`. The ADR and spec say so.
- The write-time sample cannot see a close pair that only occurs beyond 400 days (a leap-day-only
  expression, say). That is why the tick's thinning is the guarantee and the 422 is early feedback.

- cron-parser accepts 6-field (seconds) expressions and `@macros`, but they never could be stored: the
  database constraint `schedule_rules_cron_expr_five_fields` (migration 0101) requires exactly 5
  space-separated fields. The API let one through to the insert, where it failed as a `500`. (This log
  first said they were legal stored rules; that was wrong, found when a test insert hit the constraint.)
- A daylight-saving day is 23 hours long, so a floor above 23 hours would refuse or thin a daily rule
  in a DST zone: the setting is capped at 1380 minutes.
- A resume or a timezone change computes the next fire from now and is not spaced from the last fire;
  the tick thins every fire after it. Said in the spec.

## Not done

- No per-tenant fire-rate cap and no partitioning of `schedule_executions` (both rejected in the ADR).
- No admin-UI copy: the form shows the API's field error, which names the closest gap and the minimum.

## Review round 2 (conditions C1 and C2, accepted with the ADR-017 A2 sign-off)

- **C1** The tick logs a warning (`tenantId`, `ruleId`, and how long it held the rule: `heldMinutes` or
  `thinnedSteps`) and counts
  `openwind_schedule_fires_thinned_total{path}` when the floor holds a rule back: `live` when the next
  fire is later than the cron alone would give, `catch_up` once per step that dropped missed fires. The
  test is "the floored search found a later fire than the plain one", not "the search start is later
  than the tick": the latter fires for every per-minute rule even at a 1-minute floor. A pre-upgrade
  list: `rules:below-floor` (read-only, `DATABASE_URL` only) and `docs/runbooks/schedule-min-interval.md`.
- **C2** `validateCronExpr` requires exactly 5 fields separated by single spaces. That is the database's
  rule, so a doubled space is refused too (the constraint splits on single spaces); without it the
  expression would pass validation and then fail the insert.
- Not done, as agreed: the next-fires preview does not apply the floor, and the PATCH check still runs
  before the archived-rule branch (G2, G4: follow-ups).
- CodeQL then flagged the log payloads (`js/clear-text-logging`: the floor is read from the environment)
  and my whitespace trim (`js/polynomial-redos`: `/^ +| +$/` backtracks quadratically on a long run of
  spaces). The floor moved to a counter attribute (`floor_minutes`), the log says what it did instead, and
  the trim is a loop, with a test that a 200,000-space input is fast. Same call as #1190 made for the
  retention period.
