## 2026-12-24 — a restored ticket that is past due fires its overdue event at once

**Session type:** Fix (owner decision)
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1509-restore-overdue-fires-at-once`

Vijit's S-1 on #1509: a ticket restored after its due date has passed never gets an overdue event, because
`restoreEntity` only re-armed a date still ahead. The owner decided on 2026-12-24 that it should fire at once.

### Done

- `packages/entity-engine/src/archive.ts`: `restoreEntity` writes a fresh scheduled row for every restored ticket
  that has a due date, past or ahead.
- `apps/worker/src/due-date-scheduler.ts`: the stale rule now counts lateness from the later of the due date and
  the time the row was written. Without this the restore fix alone does nothing for a ticket more than 48 hours
  past due, because the scheduler drops the new row as stale. A row the scheduler left unseen for more than 48
  hours is still dropped.
- Tests: the restore unit test and the scheduler unit test (two new cases), and the real-Postgres restore case in
  `apps/api/tests/isolation/due-date-scheduling.isolation.test.ts`. Each new case fails on the old code.
- `docs/specs/due-date.md`: R4's stale rule, R6's restore line, T15 and B2.

### Verified once, not committed

A throwaway test on a real Postgres ran restore, then the real scheduler `tick()`, then the real overdue worker
(only the BullMQ queue stood in for). A ticket due 10 days ago got one job with no delay and one overdue event, and
a ticket whose event had already been written before the archive got no second one. With the scheduler change
removed the first case failed. It is not committed because `tick()` sweeps the oldest pending rows across the whole
database, so a committed copy could mark another suite's pending rows delivered if suites ran side by side.

### Good to know

- The overdue job does not look at workflow state, so restoring a ticket that was closed when archived fires its
  overdue event. The overview already leaves closed tickets out of its count; the event does not. That is the
  existing behaviour for any ticket, now reachable through restore. Not changed here.
- Running worker tests against `@platform/entity-engine` uses its built `dist/`, which was stale and still held the
  old restore rule, so the end-to-end check first failed for that reason. Rebuild it (`pnpm --filter
@platform/entity-engine build`) before such a run.
