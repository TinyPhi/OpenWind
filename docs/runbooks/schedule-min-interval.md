# Schedule rules: minimum fire interval

**Owner:** platform engineering. **Use it when:** you are about to upgrade to a build that enforces
`SCHEDULE_MIN_INTERVAL_MINUTES` (ADR-017 addendum 2026-11-30, Decision A2), or a tenant asks why a
schedule rule fires less often than its cron expression says.

## What the floor does

No schedule rule's scheduled fires may be closer together than `SCHEDULE_MIN_INTERVAL_MINUTES`
(`@platform/config`; a whole number of minutes from 1 to 1380, default **60**).

- **Creating a rule, or changing its `cronExpr`,** is refused with a `422` on `cronExpr` when the closest
  fires in a sample (the next 200 fires, or 400 days) are nearer than the floor. The message names the
  closest gap and the minimum. Only 5-field cron is accepted: a seconds field or an `@macro` is a `422`.
- **A rule that already exists** is not refused, paused or failed. The tick **thins** it: its next fire
  is computed from `max(tick time, scheduled slot + floor - 1 ms)`, and a catch-up window drops missed
  fires the same way. A rule set to `*/15 * * * *` under a 60-minute floor therefore fires hourly.

The tick's thinning is the guarantee; the `422` is early feedback and can miss a close pair that only
occurs beyond its sample.

## Before upgrading: which rules will be thinned

```bash
pnpm --filter @platform/scheduler build                                  # once per checkout
DATABASE_URL=postgres://... pnpm rules:below-floor            # the floor you run with
DATABASE_URL=postgres://... pnpm rules:below-floor --floor 30  # a floor you are considering
```

Run it from a repository checkout with dependencies installed (`pnpm install`): the script is `scripts/list-rules-below-floor.ts`,
run through `tsx`, and it is not in the runtime images. Read-only. It needs only `DATABASE_URL`, which must be the application's own (its user is a member of
the `schedule_sweeper` role, migration 0107; any other user gets "permission denied"). It reads across
tenants as that role, as the tick does, and prints the number of active and paused rules and one tab-separated line per rule that would be thinned:
tenant id, rule id, name, cron expression, timezone, the closest gap and the rule's status (`active` or `paused`).
The output is cross-tenant customer data (tenant ids, rule names, cron expressions): treat it as confidential operator data and do not paste it into tickets or chat.
A line whose gap column reads `UNPARSEABLE` is a stored expression that no longer parses. Paused rules are
included, because resuming one does not re-check its cron: the tick thins it from its first fire; the status
column tells you which ones are not firing now. Archived and deleted rules are not listed.

With no way to run the script, this lists every active and paused rule so you can read the expressions by eye
(look for `*/n` in the minute field, a comma list in it, or a `*` in the hour field):

```sql
SELECT tenant_id, id, name, cron_expr, timezone
FROM schedule_rules
WHERE status IN ('active', 'paused') AND deleted_at IS NULL
ORDER BY tenant_id, name;
```

Run it as a role that can read across tenants (the table owner, or `schedule_sweeper`).

It uses the same sample as the write-time check (the next 200 fires or 400 days), so it can miss a close
pair that occurs only beyond it; the tick still thins such a rule. A flag it does not recognise, or a
floor it cannot read, is an error: it never falls back silently, since a report for the wrong floor looks
just like a right one.

Then either tell the affected tenants their rules will fire at the floor, or set
`SCHEDULE_MIN_INTERVAL_MINUTES` to the interval they need (at most 1380).

## After upgrading: seeing the thinning

Thinning is never silent. Whenever the floor holds a rule back, the worker logs a warning
(`schedule-tick: held a rule to the minimum fire interval ...` or `... catch-up dropped missed fires ...`)
with `tenantId`, `ruleId` and how long it held the rule back (`heldMinutes` on the live path,
`thinnedSteps` on the catch-up path), and increments `openwind_schedule_fires_thinned_total`, whose
`floor_minutes` attribute is the floor in force (the floor is not in the log: it is read from the
environment, which CodeQL treats as sensitive in a log payload):

| `path`     | Counted when                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `live`     | the tick's next fire for a rule is later than its cron alone would give                                                                                  |
| `catch_up` | once per step of a catch-up window that dropped missed fires to keep the rule at the floor, and once more if slots were dropped after the last fire kept |

A late tick can count both paths (it pushed the next fire out and dropped missed fires). The live warning is
logged once per rule (and per cron expression) per worker process, so a rule set to every 15 minutes under a
60-minute floor does not warn hourly for ever; the counter still counts every fire it holds back, so use its rate,
not the log, to see how much thinning is going on. A restart, or an edit to the rule's cron, warns again. The
catch-up warning is not limited this way. The limit is per worker process, so with several worker replicas the same rule is warned about once by each; that is the limit working, not failing. The counter has no tenant or rule label (cardinality); the log has them.
A rule that keeps showing up is one whose cron is below the floor: ask the tenant to change it, or raise the
interval it needs.

## Limits

- The floor bounds scheduled slots, not the wall-clock gap: a late tick can still run two slots closer
  together, and catch-up caps that burst at `SCHEDULE_CATCH_UP_MAX`.
- A resume or a timezone change computes the next fire from now, so it is not spaced from the last fire;
  the tick thins every fire after it.
- The next-fires preview (`GET /admin/schedule-rules/:id/next-fires`) applies the floor the way the tick does. For
  an active rule the first entry is its stored next fire and the rest are phased from it, so it lists the fires the tick
  will make; for a paused rule it lists from now, because a resume computes from now. The response does not say a rule
  is being thinned.
