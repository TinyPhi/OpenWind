## 2026-12-24 — SLA scheduler follow-ups from the #1486 review

**Session type:** Fix follow-up
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1485-sla-scheduler-followups`

PrabhuVijit approved #1486 (the SLA job id fix) and left four non-blocking items. This PR does them.

### Done

- **G-1:** the changelog fragment now says no SLA breach was raised while the id was broken, that rows more than 48 hours
  overdue are dead-lettered and not raised late, and that the first pass after deploy sends a burst for the rest. A new
  runbook, [SLA breaches missed while the scheduler was broken](../../runbooks/sla-missed-breaches.md), has the query that
  lists them.
- **G-2:** `apps/worker/tests/isolation/sla-job-id.isolation.test.ts` adds jobs with `slaJobId()` to a real BullMQ queue on
  Redis: a delayed one, a past-due one, the same row twice, and the old colon id, which BullMQ refuses.
- **S-1, S-2:** the `alert-scheduler.ts` comment no longer calls the SLA id "latently broken", and the `sla-scheduler.ts`
  header no longer says a job is found by its id (nothing does that).

### Good to know

- Not done here: S-3 (an instance that leaves an SLA state and returns before the old job fires can get an early breach
  for the new stay) is a separate issue. S-4 (ADR-002 line 337 still shows the colon id) is a human edit.
- Two notes from the #1495 review (S-5, S-7): the real-queue test says why it lives in `tests/isolation/`, and the runbook says
  to read `fire_at` for the time of a miss and `created_at` only to filter. Not done: S-6 (clean up old test queues on a shared Redis).
- Whether any deployed instance ran the broken builds is not known from the repository; the runbook is for the owner to
  run on each upgrade.
- The runbook's query was run against a disposable database after the real `tick()` dead-lettered three seeded stale
  rows (two late, one with a malformed `fireAt`). It returned all three with the expected columns, which showed that it
  also lists older and malformed rows, so the runbook now says how to narrow it.
