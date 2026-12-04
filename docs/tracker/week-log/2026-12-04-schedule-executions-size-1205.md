# 2026-12-04 — Measure the size of `schedule_executions` (#1205)

The ADR-017 addendum of 2026-11-30 (Decision A1) decides not to sweep `schedule_executions` and names a size, more than
50 million rows or 10 GB, as the first reason to revisit that. Nothing measured the table, so the trigger could not fire.

## Done

- **Gauges.** `observeTableSizes(read)` in `@platform/telemetry` registers `openwind_table_rows_estimate` and
  `openwind_table_size_bytes`, labelled by table only. Telemetry holds no database client, so the worker hands in the reader.
  A failing read keeps the last values and does not fail the scrape.
- **Reader.** `apps/worker/src/table-size-metrics.ts` reads `pg_class` (`reltuples`, `pg_total_relation_size`) for
  `schedule_executions`, cached for 5 minutes, `reltuples` of -1 treated as unknown, a missing table skipped. Catalog only: no
  tenant context and no grant on the table.
- **Alerts.** `ScheduleExecutionsRowsHigh` (above 50 million) and `ScheduleExecutionsSizeHigh` (above 10 GiB), `for: 1h`,
  warning, with promtool tests for firing and for exactly-at-the-line.
- **Dashboard.** Two panels (rows and size) with the thresholds drawn.
- **Runbook** `schedule-executions-size.md`, listed in the runbooks index.

## Decisions and limits

- 10 GB is read as 10 GiB, so the alert fires slightly later than a decimal reading would.
- The row count is an estimate (`reltuples`); the alert is for order of magnitude, not an exact count.
- The third revisit trigger, a measured slowdown of the history list, is not automated; the runbook says to note the
  response time.
- No migration, schema, ADR or API change. ADR-017 is untouched.
