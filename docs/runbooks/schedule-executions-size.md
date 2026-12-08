# schedule_executions size

**Owner:** platform engineering. **Use it when:** `ScheduleExecutionsRowsHigh` or `ScheduleExecutionsSizeHigh`
fired (the table has passed 50 million rows or 10 GiB), or `ScheduleExecutionsSizeNotMeasured` fired (the size is no
longer being measured). The decision behind it is ADR-017, addendum 2026-11-30, Decision A1 (#1044, #1205).

## What the alerts mean

`schedule_executions` holds one row per schedule rule fire, and nothing sweeps it: the table is append-only on purpose
(ADR-017 addendum, Decision A1). That decision rests on the table staying cheap to keep, so its first revisit trigger
is a size: more than **50 million rows** or **10 GiB** (`pg_total_relation_size`, with indexes). The worker measures
both hourly (`apps/worker/src/schedule-executions-size.ts`), and the API and the worker expose them as
`openwind_schedule_executions_rows` and `openwind_schedule_executions_bytes`. The rows are the planner's estimate, so
they are absent until Postgres has analyzed the table; the size alert does not depend on them.

The alerts wait a second reading (`for: 1h` on an hourly measurement), so they can fire up to about two hours after
the limit is crossed.

## When a size alert fires

Crossing a limit is not an incident: nothing is failing. It means the decision not to sweep the table is due for another
look, and that is a human decision (the ADR's owner), not an operator's. **There is no supported manual delete.** An
unscoped `DELETE` as the owner role bypasses row-level security, writes no audit row and breaks the "did this fire"
guarantee the table exists for.

1. Confirm the size, as a role that can read the catalog:

   ```sql
   SELECT pg_size_pretty(pg_total_relation_size(c.oid)) AS total_with_indexes,
          pg_size_pretty(pg_relation_size(c.oid))       AS table_only,
          c.reltuples::bigint                           AS estimated_rows
   FROM pg_class c
   WHERE c.oid = to_regclass('schedule_executions');
   ```

   `estimated_rows` of -1 means Postgres has not analyzed the table yet. An exact `count(*)` is a long scan and needs a
   role that can read every tenant's rows; do not run it from the application role.

2. Find what is growing it. Rows are one per fire, so a few rules firing often account for most of them, which the
   minimum fire interval (`SCHEDULE_MIN_INTERVAL_MINUTES`, [schedule-min-interval.md](schedule-min-interval.md)) should
   already bound. Check that it has not been lowered below its default of 60 and that no rules sit below it.
3. Raise it with the ADR owner, with the number from step 1. The ADR names what a revisit looks like: a retention
   role with a grant migration and a sweep (the pattern of `0164_reporting_audit_retention_role`), which ends the
   append-only guarantee, or partitioning by month, which the addendum rejected as a heavy migration at the time. A human
   amends the ADR before any of this is built.
4. If a deletion is ever needed before that, it should look like the sweep would have: batched, scoped by `tenant_id`,
   older than a stated age, with an `admin_audit_log` entry, and written up as a step here first.

The alert stays active while the table is over a limit. Silence it for the time it takes to decide, not permanently.

## When `ScheduleExecutionsSizeNotMeasured` fires

The size alerts cannot fire without a measurement. This alert means the newest one is more than 3 hours old, or that
no process has exposed one for 12 hours. A running API keeps the last value it exposed, so a stopped check looks like a
table that has stopped growing; this alert is what tells them apart.

1. Is the worker running? The check is a repeatable BullMQ job (hourly at minute 0, and once at worker start) on the
   `schedule-executions-size` queue.
2. Look in the worker log for lines starting `schedule-executions-size:`:
   - `worker job failed`: the query or the Redis write failed; the error is in the line.
   - `schedule_executions is not in the catalog`: the database has not been migrated that far.
   - `could not be scheduled`: Redis was unreachable at worker start; restart the worker once it is back.
3. In the API or worker log, `schedule_executions size gauges: could not read the stored measurement` (at most once
   every 10 minutes) means Redis could not be read, or the stored value is corrupt.
4. The measurement is the Redis key `ops:schedule-executions-size:report` (JSON with `measuredAt`, `bytes`, `rows`; it
   expires after 6 hours). A missing key with a healthy worker means the next hourly run has not happened yet.

Restarting the worker runs a check straight away.
