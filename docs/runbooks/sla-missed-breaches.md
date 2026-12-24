# SLA breaches missed while the scheduler was broken

**Owner:** the platform owner. **Use it when:** you upgrade an instance that ran a build before #1485 was fixed
(the SLA scheduler named its jobs `sla:{id}`, which BullMQ refuses), and you need to know which SLA breaches were
never raised. A fresh install, or one that never ran those builds, has nothing to list.

The design is in [ADR-002](../decisions/ADR-002-workflow-engine.md) (SLA timers) and the scheduler header in
`apps/worker/src/sla-scheduler.ts`. This page only covers listing what was missed.

## What happened

On those builds every scheduler pass failed, so no `workflow.sla_scheduled` outbox row became a delayed job and no
`workflow.sla_breached` event was written. The rows stayed undelivered. After the fix, the first pass reads them:

| Row's `fireAt` is...             | What the scheduler does                                          |
| -------------------------------- | ---------------------------------------------------------------- |
| In the future                    | Queues a delayed job, as normal                                  |
| Past, but less than 48 hours ago | Queues it with no delay: a breach is raised at once, **late**    |
| More than 48 hours ago           | Does not raise it. Writes a `dead_letter_events` row, marks done |

A late breach is only raised if the instance is still in that state; one that has moved on is skipped.

## List what was dead-lettered

Rows older than the threshold are the breaches that will never be raised. Run as a database owner role:

```sql
select tenant_id,
       original_event_id,
       payload->>'instanceId' as instance_id,
       payload->>'stateName'  as state,
       payload->>'slaHours'   as sla_hours,
       payload->>'fireAt'     as fire_at,
       created_at             as dead_lettered_at
from dead_letter_events
where event_type = 'workflow.sla_scheduled'
  and error like 'SLA event exceeded stale threshold%'
order by tenant_id, fire_at;
```

Each row is one state an instance entered and stayed in past its SLA, with no breach raised. Check the instance in
the admin UI before you report anything: it may have moved on, so the SLA no longer applies.

The query lists **every** dead-lettered SLA event on the instance, not only the ones from the broken builds. Add
`and created_at >= '<when the broken build was deployed>'` to leave out older rows, such as a worker outage of more than
48 hours. A row whose `fire_at` is not a timestamp was dead-lettered for a malformed time, not for being late: read its
outbox row (`original_event_id`) instead of counting it as a missed breach.

On a row from the broken builds, `created_at` (shown as `dead_lettered_at`) is usually when the **fixed** build first ran and
dead-lettered it, not when the breach was missed. `fire_at` is when the breach should have fired, so read that column
for the time of the miss and use `created_at` only to filter.

## What to do

1. Run the query on each instance you upgrade, and keep the result with the upgrade notes.
2. Decide whether any customer needs to be told. That is a business call, not a code one; do not assume it either way.
3. Expect a burst of breach notifications on the first pass after deploy, for events less than 48 hours overdue.
   They are real overdue states, raised late, not duplicates.

Nothing here re-raises a dead-lettered breach. If you need one raised, that is a new decision.
