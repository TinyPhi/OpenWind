# 2026-12-04 — schedule_executions size: gauges, alerts, runbook and dashboard panels (#1205)

ADR-017's addendum of 2026-11-30 (Decision A1) keeps `schedule_executions` append-only and unswept. Its first
revisit trigger is a measured size, more than 50 million rows or 10 GB (`pg_total_relation_size`), but nothing
measured the table, so the trigger could not fire. #1205 adds the measurement.

## Done

- **Worker job** `apps/worker/src/schedule-executions-size.ts`: hourly and once at worker start, reads the table's
  `pg_total_relation_size` and the planner's row estimate (`pg_class.reltuples`) from the catalog and leaves
  `{ measuredAt, bytes, rows }` in Redis under `ops:schedule-executions-size:report` for 6 hours. It reads no table
  and nothing tenant-scoped, so it runs as the normal app role with no grant, and it never does a `count(*)` on a table
  this size. `reltuples` is -1 until Postgres has analyzed the table; the rows are then left out rather than guessed.
  A table missing from the catalog is logged and skipped, so a database the migration has not reached does not fail the
  job every hour.
- **Gauges** in `packages/telemetry/src/metrics.ts`, read from that Redis key at scrape time (the pattern of the
  Zitadel key-expiry gauges), so the API and the worker both expose them, with one Redis read per scrape:
  `openwind_schedule_executions_bytes`, `openwind_schedule_executions_rows` and
  `openwind_schedule_executions_measured_timestamp_seconds`. `packages/telemetry` has no database dependency, which is
  why the query lives in the worker. A report that is not valid, or a Redis failure, is logged at `warn` at most once
  every 10 minutes and exposes nothing for that scrape.
- **Alerts**: `ScheduleExecutionsRowsHigh` (50,000,000 rows) and `ScheduleExecutionsSizeHigh` (10,737,418,240 bytes, 10
  GiB as `pg_size_pretty` counts a GB), each warning with `for: 1h`, so the page says which limit was crossed. And
  `ScheduleExecutionsSizeNotMeasured`: the newest measurement is more than 3 hours old, or none has been exposed for
  12 hours. Seven promtool cases cover over, exactly at the limit, no measurement, a frozen measurement that resumes,
  and a measurement that was never exposed.
- **Runbook** `docs/runbooks/schedule-executions-size.md`, linked from every alert: what crossing a limit means (a
  decision for the ADR's owner; no supported manual delete) and how to find out why the measurement stopped.
- **Dashboard**: two panels on the OpenWind Platform dashboard, rows and size, each with its limit drawn as a
  threshold line.

## Review round (PrabhuVijit and abmish, 2026-12-04)

Taken from the review of head `7931337d`: G1 (the scrape callbacks no longer swallow errors), G2 (one alert per limit,
and a runbook), G3 (a stopped check is no longer indistinguishable from a small table), S1 (one batch callback, one
Redis read), S2 (a missing table is a logged skip), S3 (`.catch` on scheduling the job).

- G3 was proposed as `absent_over_time` on the size series. That alone would not fire while an API process is running:
  the SDK keeps the last value a gauge exported, so the series stays present with a stale value until the process
  restarts. The measurement time is exposed instead, and the alert reads its age (and its absence).

## Decisions kept for the owner

- The cadence (hourly), the 6-hour expiry of the report and the 3-hour staleness limit are my choice, not from the
  issue.
- The 10 GB of the addendum is read as 10 GiB, matching `pg_size_pretty`. If decimal GB was meant, the byte limit in
  `alert.rules.yml` and the dashboard changes to 10,000,000,000.
- The alerts are warnings, not pages: the addendum says to revisit a decision at this size, not that something is
  failing.
- #1226 closes the same issue with a generic `openwind_table_*{table=...}` shape and a live catalog read at scrape time.
  Only one of the two should merge; this PR keeps the Zitadel key-expiry pattern the review found sound.

## Found while building

- A gauge keeps its last exported value for the life of a process. An expired key therefore removes the series only
  from a process that starts afterwards; the tests that expect an absent series run before the one that stores a value.
- `pnpm test:alerts` needs a running Docker daemon. The same cases pass with the standalone `promtool` v2.53.0
  (`promtool test rules docker/observability/alert.rules.test.yml`).
- `humanize1024` renders 12 GiB as `12Gi`, so the alert text reads `12GiB`.

## Verification

- Unit: `schedule-executions-size.test.ts` (worker) and `metrics-schedule-executions-size.test.ts` (telemetry: values,
  absent series, invalid reports, warning rate limit, one Redis read per scrape); `alert-rules.test.ts` requires the
  rules to read all three gauges and pins the 50 million and 10 GiB thresholds.
- promtool: `check rules` and `test rules` pass, and the new cases fail against the rules file without the alerts.
- The exact SQL was run on a real Postgres 17 as a role with only `SELECT, INSERT` on a table with forced row-level
  security: 38,928,384 bytes and 200,000 rows after `ANALYZE`, matching `pg_total_relation_size` and `count(*)`; -1 rows
  before the first `ANALYZE`; an empty result when the table is missing.
