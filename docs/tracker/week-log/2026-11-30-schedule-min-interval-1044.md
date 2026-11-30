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

- cron-parser accepts 6-field (seconds) expressions, so `* * * * * *` was a legal rule. The floor refuses
  it at write time, even at the smallest floor, and the message speaks in seconds for such gaps.
- A daylight-saving day is 23 hours long, so a floor above 23 hours would refuse or thin a daily rule
  in a DST zone: the setting is capped at 1380 minutes.
- A resume or a timezone change computes the next fire from now and is not spaced from the last fire;
  the tick thins every fire after it. Said in the spec.

## Not done

- No per-tenant fire-rate cap and no partitioning of `schedule_executions` (both rejected in the ADR).
- No admin-UI copy: the form shows the API's field error, which names the closest gap and the minimum.
