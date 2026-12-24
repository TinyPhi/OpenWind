## 2026-12-24 — an old SLA job raised a breach for a later stay in the same state (#1494)

**Session type:** Bug fix
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1494-sla-stale-job-new-stay`

Filed from the review of #1486 (S-3). Not caused by the job id fix: it predates it and was hidden while no
job was ever queued.

### Decided

- **How the breacher knows a job is from an earlier stay: a newer `workflow.sla_scheduled` row exists for the
  same instance and state.** Every stay writes its own row, so a newer row means the instance entered the
  state again. This needs no change to the engine, the outbox payload or the job data. The alternatives in the
  issue (a state-entry time or the stay's event id in the job) need the breacher to know what the current
  stay is, and nothing stores that: there is no state-entry column, and the scheduler marks every queued row
  delivered, so `delivered_at` cannot tell a cancelled stay from a queued one.
- A missing own row falls through to the breach, as before. The check skips a job only on evidence of a
  newer stay, never because it could not find its own row.

### Done

- `sla-breacher.ts`: after the existing "still in this state" check, one query joins the job's own outbox row
  to any newer scheduled row of the same tenant, instance and state, and skips with an info log.
- `apps/worker/tests/isolation/sla-stale-job-new-stay.isolation.test.ts` (4, real Postgres and the real engine,
  which enters, leaves and re-enters a state): a single stay still breaches; the old job raises nothing for
  the later stay; the later stay's job raises one; another tenant's newer row for the same instance id does
  not suppress a breach. Before the fix the old job raised a breach and both jobs together raised two.
- One unit case for the skip in `sla-breacher.test.ts`.

### Good to know

- The check runs once per fired job, on a table read by tenant and event type. A breach is rare, so it is
  not on a hot path; if the outbox grows large enough for it to show, the fix is an index on the
  instance and state, not a different rule.
- A state that is entered, left and entered again before the first job is ever queued needed no fix: the
  engine cancels the first row, so only one job exists.
