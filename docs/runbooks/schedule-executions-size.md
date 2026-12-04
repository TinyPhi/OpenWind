# Runbook: `schedule_executions` size (ADR-017 addendum, #1205)

**Owner:** platform on-call. **Use it when** `ScheduleExecutionsRowsHigh` or `ScheduleExecutionsSizeHigh` fires, or when
you want to see how large the execution history has grown.

Decision: [ADR-017](../decisions/ADR-017-temporal-scheduler.md), addendum 2026-11-30, Decision A1. Aged rows of
`schedule_executions` are **not** swept; the table stays append-only for the application, so "did this fire, and what
happened" can always be answered. The cost of that is that the table grows without bound. The addendum names a size as
the first reason to revisit the decision: **more than 50 million rows or 10 GB**
(`pg_total_relation_size('schedule_executions')`), or a measured slowdown of the execution-history list.

## What is measured

The worker reads the catalog (`pg_class`) at most every 5 minutes and exposes, per table:

| Series                         | Meaning                                                                                              |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `openwind_table_rows_estimate` | `reltuples`, the planner's row estimate. Autovacuum keeps it current; absent until the first ANALYZE |
| `openwind_table_size_bytes`    | `pg_total_relation_size`: the table with its indexes and TOAST                                       |

Both carry only a `table` label. The Grafana dashboard "OpenWind Platform" shows the two for `schedule_executions`
with the thresholds drawn. The alerts fire after an hour above the line: rows above 50 million, or size above
10 GiB (the ADR says 10 GB; the rule uses the binary figure, so it fires slightly later).

## Check it by hand

```sql
SELECT reltuples::bigint AS estimated_rows,
       pg_size_pretty(pg_total_relation_size(oid)) AS total_size
FROM pg_class
WHERE oid = 'schedule_executions'::regclass;

SELECT count(*) FROM schedule_executions;   -- exact, and slow on a large table
```

## When it fires

1. Look at the growth rate on the dashboard panels. A table that crossed the line slowly is a different problem from one
   that doubled in a week.
2. Check for a rule firing far more often than intended. The minimum fire interval
   (`SCHEDULE_MIN_INTERVAL_MINUTES`, [schedule-min-interval.md](schedule-min-interval.md)) bounds each rule's rate, so a
   large table with the floor in force usually means many rules, not one runaway rule.
3. Measure the history list. The second revisit trigger is a measured slowdown of the execution-history list in the
   admin UI; note its response time at the current size.
4. **Do not delete rows by hand.** An unscoped owner-role `DELETE` bypasses row-level security, writes no audit row and
   breaks the "did this fire" guarantee the decision defends. There is no supported manual delete.
5. Raise the decision with the owner: the addendum keeps a sweep through a narrow retention role available (rows past the
   noise window, default 90 days, batched, scoped by `tenant_id`, with an `admin_audit_log` entry), but it ends
   append-only for this table and needs an ADR-017 amendment first. A human writes that amendment; this runbook only tells
   you when to ask for it.

## If the series are missing

- **No `openwind_table_size_bytes` at all:** the worker is not running, or its `/metrics` target is down (check
  `up{job="openwind-worker"}`).
- **Size present, rows missing:** the table has not been analysed yet (`reltuples` is -1). Run `ANALYZE schedule_executions;`
  or wait for autovacuum.
- The alerts stay quiet while there is no series to match, so a missing series is not a healthy one.
