# 2026-12-04 — schedule_executions size: gauges, alert and dashboard panels (#1205)

ADR-017's addendum of 2026-11-30 (Decision A1) keeps `schedule_executions` append-only and unswept. Its first
revisit trigger is a measured size, more than 50 million rows or 10 GB (`pg_total_relation_size`), but nothing
measured the table, so the trigger could not fire. #1205 adds the measurement.

## Done

- **Worker job** `apps/worker/src/schedule-executions-size.ts`: hourly and once at worker start, reads the table's
  `pg_total_relation_size` and the planner's row estimate (`pg_class.reltuples`) from the catalog and leaves
  `{ measuredAt, bytes, rows }` in Redis under `ops:schedule-executions-size:report` for 6 hours. It reads no table
  and nothing tenant-scoped, so it runs as the normal app role with no grant, and it never does a `count(*)` on a table
  this size. `reltuples` is -1 until Postgres has analyzed the table; the rows are then left out rather than guessed.
- **Gauges** `openwind_schedule_executions_bytes` and `openwind_schedule_executions_rows` in
  `packages/telemetry/src/metrics.ts`, read from that Redis key at scrape time (the pattern of the Zitadel key-expiry
  gauges), so the API and the worker both expose them. `packages/telemetry` has no database dependency, which is why
  the query lives in the worker.
- **Alert** `ScheduleExecutionsTableLarge` (warning, `for: 1h`) on either value crossing its limit: 50,000,000 rows, or
  10,737,418,240 bytes (10 GiB, as `pg_size_pretty` counts a GB). Four promtool cases: rows over, bytes over, exactly at
  both limits, no measurement.
- **Dashboard**: two panels on the OpenWind Platform dashboard, rows and size, each with its limit drawn as a
  threshold line.

## Decisions kept for the owner

- The cadence (hourly) and the 6-hour expiry of the report are mine, not from the issue.
- The 10 GB of the addendum is read as 10 GiB, matching `pg_size_pretty`. If decimal GB was meant, the byte limit in
  `alert.rules.yml` and the dashboard changes to 10,000,000,000.
- The alert is a warning, not a page: the addendum says to revisit a decision at this size, not that something is
  failing.

## Found while building

- A gauge keeps its last exported value for the life of a process. A key that has expired therefore removes the series
  only from a process that starts afterwards, so the alert does not go quiet on a stopped check, and it also cannot
  clear while the table only grows. The tests that expect an absent series run before one that stores a value.
- `pnpm test:alerts` needs a running Docker daemon. The same cases pass with the standalone `promtool` v2.53.0
  (`promtool test rules docker/observability/alert.rules.test.yml`).

## Verification

- Unit: new `schedule-executions-size.test.ts` (worker, 8 tests: parsing, unanalyzed table, missing table, report
  contents and expiry, schedule) and `metrics-schedule-executions-size.test.ts` (telemetry, 5 tests: values, absent
  series, unknown rows, malformed and negative values, non-JSON); `alert-rules.test.ts` now also requires the rule to
  read both gauges.
- promtool: `check rules` and `test rules` pass; the four new cases fail against the rules file without the alert.
- The exact SQL was run on a real Postgres 17 as a role with only `SELECT, INSERT` on a table with forced row-level
  security: 38,928,384 bytes and 200,000 rows after `ANALYZE`, matching `pg_total_relation_size` and `count(*)`; -1 rows
  before the first `ANALYZE`; an empty result when the table is missing.
