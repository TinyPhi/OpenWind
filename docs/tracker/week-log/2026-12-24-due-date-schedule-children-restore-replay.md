## 2026-12-24 — due dates for sub-tickets and restored tickets, and one overdue event per date (#1501, #1502, #1503)

**Session type:** Bug fix
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1501-due-date-schedule-children-restore-replay`

The three code gaps found while restoring `docs/specs/due-date.md` (#1496), fixed together because each one is
a path that writes or restores a due date without going through the one place that schedules it.

### Done

- **#1501:** `createChildRelation` now calls the engine's `rescheduleDueDate` (exported from `engine.ts`) in the
  same transaction as the sub-ticket insert, so all four callers are covered by one change.
- **#1502:** `restoreEntity` reads the due dates of the batch before clearing `deleted_at`, then writes a fresh
  scheduled row for each restored ticket whose date is ahead. Archive marks the old row delivered, and
  `rescheduleDueDate` marks any pending row delivered first, so an archive and restore twice leaves one.
- **#1503:** the overdue worker takes a per-ticket advisory lock and skips when an `entity.due_date_overdue`
  already exists for the same ticket and due date. This also closes the case the issue did not name: a restore
  re-arms a second job for the same date while the first is still queued.
- The four comments that cited the missing `ui-feature-checklist-and-rules.md §2.8` now cite R7 of the spec
  (#1507, first part). The `§2.4` and `§2.5` citations in `notification-recipients.ts` are notification rules
  and stay for the rest of #1507.
- `docs/specs/due-date.md`: the three `✗` marks are now `✓`, T14 to T16 done, B1 to B3 marked fixed.

### Found on the way

- **`restoreEntity` never worked against a real database.** It bound a raw `Date` into a `sql` template, and the
  postgres.js driver Drizzle is configured with does not serialise a `Date` there, so the first query of every
  restore failed. Only mocked unit tests covered it (`archive.test.ts`, `children.test.ts`), which is why nothing
  caught it. Fixed by matching the batch with `eq()`, which maps the value through the column. It sits in the
  path of #1502, so it is in this PR. **Worth a check on any deployed stack:** the restore endpoint should have
  been returning 500.

### Verification

- Prove-It: the API test failed on the old code (0 rows for the sub-ticket; the driver error on restore), and the
  worker replay test wrote 2 events for a replay and for two concurrent jobs. All pass with the fix.
- New: `apps/api/tests/isolation/due-date-scheduling.isolation.test.ts` (4) and
  `apps/worker/tests/isolation/due-date-overdue-replay.isolation.test.ts` (5), both against a real Postgres.
  The worker's unit test gained one case.

### Good to know

- The overdue guard compares the due date as the job carries it with the one stored on the earlier event, both
  from `toISOString()`. A row written by an older build has the same format.
- Nothing here changes the approaching job. A second approaching signal for the same date is possible after a
  restore and is not covered; it is a notification, not an automation trigger.
