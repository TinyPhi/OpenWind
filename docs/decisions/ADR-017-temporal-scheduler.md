# ADR-017: Temporal Scheduler — Automatic Ticket Creation on Schedule

**Status:** Accepted.  
**Date:** 2026-09-16.  
**Deciders:** Engineering Lead.  
**Related to:** ADR-002 (workflow engine), ADR-003 (field validation), ADR-004 (config-first module design),
ADR-014 (notification SLA/retry), ADR-016 (on-call routing — teams/services/severity).  
**Supersedes:** —  
**Superseded by:** —

---

## Context

### Problem — Recurring workflows require manual ticket creation

Several standard business workflows are inherently time-triggered: a monthly leadership review
that needs slides prepared, a weekly standup that needs a written summary, a quarterly
compliance check, a weekly revenue-vs-target reconciliation. Today, someone must remember to
create the ticket at the right time and fill in the right fields. That memory requirement is
a recurring operational cost: reminders get missed, tickets start late, and the person who
was supposed to be reminded has to be chased.

The platform already has a rich workflow engine, entity engine, and automation engine. What it
lacks is a temporal trigger — a way to say "start this workflow at this time, every week/month,
and assign it to the right person automatically." Once a ticket exists in the workflow, all the
existing tooling (SLA, automation rules, notifications) takes over. The gap is the initial
ticket creation step.

### What already exists that this ADR builds on

- BullMQ worker (`apps/worker`) — already runs SLA scheduler, notification worker, alert worker;
  temporal scheduler is a new tick added to the same process
- Entity engine `createEntity(db, tenantId, input)` — creates tickets with arbitrary fields;
  temporal scheduler calls this directly (`packages/entity-engine/src/engine.ts:226`)
- `admin_audit_log` — append-only, tenant-scoped; already carries dot-notation action strings
- On-call routing (ADR-016) — `teams` and `services` tables now exist; schedule rules can
  reference them in the ticket template for auto-assignment
- Severity system fields (ADR-016) — ticket entity type now has `severity` as a system field;
  schedule rules can pre-set severity in the template

---

## Decision

### Decision 1 — DB-polling approach, not BullMQ repeatable jobs

Each schedule rule stores its own `next_fire_at` timestamp. The worker polls once per minute
for rules where `next_fire_at <= now() AND status = 'active'` and executes them.

Considered alternative: use BullMQ's built-in `repeat` option to schedule a repeatable job
per rule. Rejected for three reasons:

1. **State synchronisation burden.** BullMQ's repeatable job state lives in Redis. When a rule
   is paused, updated, or deleted via the API, the corresponding BullMQ job must be found and
   mutated. This creates a two-phase write (DB + Redis) that is hard to keep atomic — the API
   succeeds but the BullMQ job silently isn't removed, or vice versa after a Redis restart.

2. **No per-tenant inspection.** There is no efficient way to list "all repeatable jobs for
   tenant X" from BullMQ. Admin UI features (execution history, rule status, next-fires preview)
   would require DB queries anyway, making BullMQ's scheduler state redundant.

3. **Rolling-deploy safety.** `SELECT FOR UPDATE SKIP LOCKED` on the `schedule_rules` table
   guarantees exactly-once execution across multiple worker instances during a rolling deploy,
   without any Redis coordination.

The DB-polling approach is the same pattern as the existing SLA scheduler (which already polls
the `workflow_instances` table for SLA deadlines). It is consistent with the architecture and
has no new external dependency.

### Decision 2 — Cron expression as the canonical schedule format

Cron expressions (5-field standard) are stored in `schedule_rules.cron_expr` as the canonical
format. The API also accepts a `recurrence` object (friendly structure) that is translated to
cron at write time before storage. The UI exposes friendly presets (every day at X, every Monday
at X, every 1st of month at X, every Nth weekday of month at X) and a raw cron input for power
users.

Considered alternative: store a structured recurrence object (daily/weekly/monthly/custom with
sub-fields). Rejected because:

- Nth-weekday-of-month patterns (e.g. "first Tuesday of every month") are standard cron but
  awkward to express in a custom structured format.
- Many admins already know cron syntax; the raw input is a power-user escape hatch.
- A single format in the DB means validation and `next_fire_at` computation have one code path.

`cron-parser` (new dependency — the existing SLA scheduler in `apps/worker/src/sla-scheduler.ts`
uses plain `setInterval`, not cron-parser) is used for validation and `next_fire_at` computation.
`cronstrue` (new lightweight dep) is used for the human-readable cron description returned in the
API response.

### Decision 3 — Closed-whitelist `{{variable}}` title templating

Title and description templates support `{{variable}}` substitution where variables are drawn
from a fixed whitelist: `date`, `month`, `month_short`, `year`, `week`, `rule_name`. Unknown
tokens pass through as literals. Template rendering is a regex replace — no template engine is
involved.

Considered alternative: a full template engine (Handlebars, Mustache, Liquid). Rejected because
server-side template injection (SSTI) is a real risk when user-supplied template strings are
evaluated with a rich engine. The whitelist approach is zero-risk: the substitution function
cannot be made to execute arbitrary code regardless of template content.

The whitelist is designed to cover the most common patterns observed in real recurring workflows
(date-in-title, month-in-title, week-number). It can be extended conservatively without changing
the security model.

### Decision 4 — Skip missed fires by default; catch-up optional with a hard cap

`catch_up: false` (the default) means: if the worker was down when a rule should have fired,
those fires are skipped. `next_fire_at` is advanced to the next future cron time; all missed
fires are logged as `status: 'skipped'` in `schedule_executions`.

`catch_up: true` means: on resume or worker restart, missed fires are executed in chronological
order, capped at a maximum of 24. Fires beyond the cap are logged as `skipped`. The cap is an
absolute safety guardrail — a rule that fires every hour and a worker that was down for a week
would otherwise try to create 168 tickets in a single catch-up run.

Rationale for choosing skip as default: most recurring workflows (weekly review, monthly report)
are date-contextual — a "September leadership review" ticket created in October after a missed
fire is worse than no ticket, because it creates confusion about whether it is the September or
October review. Catch-up is available for workflows where catching up is genuinely useful (e.g.
a daily data import task where a missed day should be replayed).

### Decision 5 — Ticket creation attributed to the rule's creator, not a system user

Tickets created by the scheduler are attributed to `schedule_rules.created_by` (the admin who
created the rule), not to a synthetic "system" user. This maintains the audit trail — the ticket
is traceable to the human who configured it — and avoids the complexity of a special system
identity with elevated permissions.

The `created_by` user must remain active in the tenant for fire-time ticket creation to succeed.
If the user is deactivated, the execution logs `ASSIGNEE_NOT_IN_TENANT` and the ticket is not
created. The admin UI surfaces this via the `failed` status in execution history.

Considered alternative: a per-tenant "scheduler bot" user. Rejected as unnecessary complexity
(requires managing a synthetic identity, roles, and permissions across tenants) for a low-value
improvement. If a user-deactivation failure pattern becomes common, a `system_user_id` column
can be added to `schedule_rules` as a future override.

### Decision 6 — Template re-validation at fire time, not just at write time

Template field values are validated against the entity type schema at rule creation (for
immediate feedback) and again at fire time (as a safety net). Entity type schemas can change
between rule creation and fire — a field may be renamed, removed, or have its type changed.
Fire-time validation failure logs the execution as `failed` with a stable `error_code` and
advances `next_fire_at` rather than blocking the rule. The admin sees the failure in execution
history and can update the template.

The rule is not automatically paused on a single fire failure, because a transient failure
(e.g. entity engine unreachable) would incorrectly disable a working rule. The admin can choose
to pause manually if the failure is persistent.

---

## Consequences

### Positive

- Recurring workflows start automatically without anyone having to remember a date or create
  a ticket manually.
- The scheduler integrates with the existing entity engine, workflow engine, and automation
  engine — once the ticket is created, all existing tooling (SLA, on-call routing from
  ADR-016, severity notifications from ADR-016) applies without any special handling.
- DB-polling is operationally simple: no Redis state to synchronise, no external scheduler
  service, observable via standard SQL queries.
- Template substitution is safe by design — the whitelist approach eliminates SSTI entirely.

### Negative and mitigations

- **1-minute polling granularity means up to 60 s of scheduling jitter.** Acceptable for
  administrative workflows (report prep, review kickoffs); not suitable for sub-minute precision.
  Mitigation: documented constraint; the spec explicitly out-of-scopes second-level granularity.
- **Deactivated rule creator blocks ticket creation.** Mitigation: execution logged as `failed`;
  admin UI surfaces it; admin can update `created_by` or re-create the rule.
- **Entity type schema changes can break existing rules.** Mitigation: fire-time re-validation
  with stable error codes; execution history makes the failure immediately visible; rule not
  auto-paused so it recovers automatically if the schema change is reverted.
- **Tick duration scales with number of due rules.** Mitigation: `SELECT FOR UPDATE SKIP LOCKED`
  allows multiple worker instances to split the load; the due-rules index (`next_fire_at` where
  `status = 'active'`) keeps the poll fast; p99 ≤ 5 s target enforced by integration test.

---

## Deferred Decisions

| Deferred item                                                | Trigger to revisit                                             | Why deferred                                                             |
| ------------------------------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| One-shot (non-recurring) scheduled tickets                   | Admin request for "create this ticket once at 3pm next Friday" | Lower value than recurring; can be modelled as a rule with a future date |
| External calendar sync (Google Calendar, Outlook trigger)    | Customer request for calendar-driven ticket creation           | Requires OAuth per-user and connector-level complexity (Phase 3A)        |
| Sub-minute granularity                                       | Workflow requiring near-real-time triggers                     | BullMQ delayed jobs are the right tool for that; different problem       |
| Multi-ticket templates (one rule creates N tickets per fire) | Admin request for "create one ticket per team"                 | Single-ticket-per-fire keeps execution semantics simple; extend later    |
| Scheduler for non-ticket entity types                        | Request to auto-create meetings, tasks, reviews as other types | Ticket is the highest-value case; generalise once pattern is proven      |

---

## Open Questions

| ID   | Question                                                                                                                      | Status           | Evidence / answer                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OQ-1 | Should admins be able to configure a `system_user_id` on a rule to decouple rule execution from the creator's account status? | Accepted default | v1: no — ticket attributed to creator; revisit if deactivated-user failures become common in pilot data. Review 2026-09-28: no code change found; v1 still attributes tickets to the rule creator (Decision 5). **Recommended (2026-09-28), pending acceptance:** no action; revisit only on real incident data.                                                                                                                                                      |
| OQ-2 | Should a persistent failure (e.g. 3 consecutive failed executions) auto-pause the rule and notify the admin?                  | Accepted default | v1: no auto-pause; admin monitors via execution history; revisit once execution history UI is live. Review 2026-09-28: not built. Related open work is #580 (3F Phase 3 worker, still open), whose scope includes Prometheus alert rules in `prometheus/alerts/schedule.yml` but not auto-pause. **Recommended (2026-09-28), pending acceptance:** decide auto-pause alongside #580's alerting scope rather than as a separate effort; owner = whoever picks up #580. |
| OQ-3 | Should `GET /admin/schedule-rules` surface the next-fires preview inline (rather than requiring a separate request per rule)? | Accepted default | v1: separate `/next-fires` endpoint; inline preview would increase list endpoint cost. Review 2026-09-28: the schedule-rules admin UI (PR #624, `0bee194`) appears to use the separate `/next-fires` endpoint as designed. **Recommended (2026-09-28), pending acceptance:** leave as-is unless the separate-request pattern proves to be a UX problem in practice.                                                                                                   |

---

## Implementation status

_Historical (noted 2026-12-08): this list was written when the ADR was accepted. Items are not re-verified here. Current delivery state is in `docs/tracker/roadmap-tracker.md` and `docs/tracker/week-log/`._

1. Create GitHub issues for the 4-phase task breakdown in `docs/specs/temporal-scheduler.md`.
2. Begin Phase 1 (DB migrations 0100–0102) once the ADR is accepted. **Done: Phases 1–4 are merged (CLAUDE.md, track 3F).** The scheduler tables landed as 0101 and 0102.
   (Migrations 0090–0091 are already occupied; 3E on-call routing takes 0092–0099;
   3F therefore starts at 0100 — see `docs/temporal-scheduler-design.md` §7.)

---

## Addendum 2026-11-30 — Retention of `schedule_executions`

**Status:** Accepted 2026-11-30 by PrabhuVijit (owner): Decision A1 unconditionally; Decision A2 with the two conditions recorded under it. Source: #1044 (split out of #636); `docs/specs/retention-classes.md` item 7.

### Context

The execution log is append-only for the app role: `app_user` holds `SELECT, INSERT` on
`schedule_executions` and nothing else (migration 0102), and the spec says its rows are never updated
or deleted. The daily retention sweep (#1027) now covers `notification_recipients`, `notifications`,
`connector_delivery_attempts`, `dead_letter_events` and `idempotency_keys`, but not this table,
because sweeping it needs a `GRANT DELETE` migration and an amendment to this ADR. The question this
addendum answers: do aged execution rows need sweeping at all?

### Decision A1 — Aged `schedule_executions` rows are not swept; the table stays append-only

A row is `id`, `tenant_id`, `rule_id`, `scheduled_at`, `fired_at`, `status`, `entity_instance_id`,
a sanitized `error_code` and `created_at`. On those facts:

- **It holds no personal data.** Anything that names a person lives in the ticket the fire created
  and in the audit log, and those have their own retention and erasure paths. Per-user erasure
  needs nothing from this table. The invariant is that `error_code` is a classified code, never a
  raw message (`classifyScheduleError` in `apps/worker/src/schedule-tick-worker.ts`); the third
  revisit trigger below is that invariant breaking.
- **Nothing depends on old rows.** The tick decides what is due from `next_fire_at` on the rule;
  there is no unique constraint on `(rule_id, scheduled_at)` and no code reads the log to decide a
  fire. Only the execution-history endpoint and its UI read it.
- **Tenant purge already removes it** (`docs/specs/gdpr-erasure-coverage.md`, the privileged
  pre-step), as does a sandbox reset (`apps/worker/src/sandbox-reset-worker.ts`), so the one
  erasure obligation that touches it is met.
- **Reads stay cheap at any size.** The history list is cursor-paginated over
  `schedule_executions_rule_idx (rule_id, scheduled_at)`; `schedule_executions_tenant_idx` covers the
  per-tenant read.
- **Growth is one row per fire, and Decision A2 bounds the fires.** A daily rule adds about 365 rows
  a year. Cron is 5-field and minute-level and was validated only for parseability, so a rule could
  fire every minute: about 525,600 rows a year, and, worse, about 525,600 tickets, each far heavier
  than its log row. Decision A2 puts a floor under the fire rate; with the default 60-minute floor
  the worst case is 8,760 rows a year per rule.
- **Sweeping costs more than it protects.** It needs a narrow retention role with an RLS policy
  confined to this table, a grant migration, a sweep step and an isolation test (the pattern of
  `0164_reporting_audit_retention_role`), and it ends the append-only guarantee on a log that
  exists to answer "did this fire, and what happened".

Rejected alternative: sweep rows past the noise window (default 90 days) through a narrow retention
role, as above. It is small to add and the pattern exists, so it stays available if a trigger below
fires; it is not worth the loss of append-only today.

### Decision A2 — A minimum fire interval, 60 minutes by default

The execution log is the cheapest part of a fire. The cost of an abusive rule is the ticket it creates
every time (entity row, workflow events, audit rows, SLA timers, notifications, on-call routing), and
sweeping the log would not touch it. This ADR already scopes the scheduler to administrative workflows
(report preparation, review kickoffs) and says it is not for fine-grained timing, so the floor is
consistent with Decision 4's stance.

- **The floor.** `SCHEDULE_MIN_INTERVAL_MINUTES` (`@platform/config`), an integer from 1 to 1380,
  default 60. A rule's fires may never be closer together than this. The cap is 23 hours so that a
  daily rule is never refused or thinned by a 23-hour daylight-saving day.
- **At write time**, creating a rule or changing its `cron_expr` is rejected with `422` on `cronExpr`
  when the closest pair of fires in a sample is nearer than the floor. The sample is the next 200
  fires or 400 days, whichever ends first, so an irregular expression such as `0,5 * * * *` is caught,
  not only a plain `* * * * *`. The sample can miss a sub-floor pair that only occurs beyond it, so the
  write-time check gives early feedback; it is not the guarantee.
- **At fire time** the tick computes the next fire from `max(tick time, scheduled slot + floor - 1 ms)`,
  and the catch-up window thins missed fires the same way. This is the guarantee: **scheduled slots**
  of a rule are never closer together than the floor, whatever its expression, including rules created
  before the floor existed and rules left below it when the setting is raised. Such a rule is thinned,
  not paused or failed. It bounds the rate, not the wall-clock gap: a late tick (a worker outage, a
  slow tick) can still run two slots closer together in real time, and catch-up already caps that
  burst at `SCHEDULE_CATCH_UP_MAX`. A resume or a timezone change computes the next fire from now and
  is not spaced from the rule's last fire; the tick thins every fire after it.
- **Accepted with conditions** (PrabhuVijit, 2026-11-30; the default stays at 60):
  - **C1, thinning is visible.** Whenever the floor holds a rule back, the tick logs a warning with
    `tenantId`, `ruleId` and the floor, and increments `openwind_schedule_fires_thinned_total` (live,
    and catch-up when missed fires are dropped). The runbook
    (`docs/runbooks/schedule-min-interval.md`) gives a pre-upgrade way to list the active rules whose
    closest fires are below the floor.
  - **C2, only 5-field cron is accepted.** `validateCronExpr` requires exactly 5 fields separated by
    single spaces. cron-parser would also read a leading seconds field or an `@macro`; neither can be
    stored (the database constraint `schedule_rules_cron_expr_five_fields`, migration 0101, has always
    required exactly 5), but the API let one through to the insert, where it failed as an unexplained 500. C2 makes that a clear 422, so "6-field is refused" holds at any floor value.
  - Follow-up, not a condition: the next-fires preview should apply the floor, by thinning the listed
    slots or by flagging the rule as thinned.
- **Out of scope.** A per-tenant fire-rate cap, and partitioning the log by month.

Rejected alternatives: a per-tenant rate cap (treats the symptom and adds state to track) and
partitioning `schedule_executions` (a heavy migration on a table with foreign keys, for a cost that
the floor removes).

### Consequences

- #1044 closes with this addendum's acceptance and needs no code of its own. Decision A2 is
  implemented separately (#1202). `docs/specs/retention-classes.md` item 7 says the table is outside
  the sweep by decision, not by omission.
- The table grows without bound, and nothing measures its size today. The first revisit trigger
  below is the bound, so its acceptance carries a follow-up, #1205, to add the table's size
  to the database dashboard. There is no supported manual delete: an unscoped owner-role `DELETE` bypasses row-level
  security, writes no audit row and breaks the "did this fire" guarantee this decision defends. If
  one is ever needed, it should look like the sweep would have: batched, scoped by `tenant_id`, older
  than a stated age, with an `admin_audit_log` entry, and written up as a runbook step first.

### Revisit triggers

| Trigger                                                                                                                          | Why it matters                                                        |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| More than 50 million rows or 10 GB (`pg_total_relation_size('schedule_executions')`), or a measured slowdown of the history list | The reads and storage are the only costs of keeping the rows          |
| A customer or regulator requires a retention limit on execution history                                                          | The decision above is about cost, not a policy that history must stay |
| A column that can carry personal data is added (for example free text in the error)                                              | Fact 1 above would no longer hold                                     |
| The floor is lowered below 15 minutes, or a use case needs sub-hourly rules at scale                                             | The growth bound and the ticket-volume argument in A2 would change    |
