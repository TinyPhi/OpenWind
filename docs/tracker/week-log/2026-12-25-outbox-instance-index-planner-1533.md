# 2026-12-25 — Stable planner check for the outbox reschedule query (#1533)

**Track:** none (worker test; a flaky isolation test).

## Done

- `outbox-instance-index.isolation.test.ts` plans the real reschedule `UPDATE` again, `delivered_at IS NULL`
  included. The workaround in #1524 had removed that predicate, so the probe no longer planned the query the worker
  runs.
- Each probe now seeds 5,000 undelivered rows for its own tenant and runs `ANALYZE` inside one transaction that is
  rolled back. `delivered_at IS NULL` is then not selective, so the planner prefers `outbox_events_instance_idx`
  over `outbox_events_undelivered_idx` whatever other tests leave in the table. No other session sees the rows,
  so the cross-tenant outbox poller tests cannot claim them.
- The `pg_indexes` check is unchanged, and the probe still fails if the query and the index expression drift
  apart.

## Not done

- Not run against a local Postgres in this session (the local database did not accept the test credentials). CI's
  isolation job is the check.
