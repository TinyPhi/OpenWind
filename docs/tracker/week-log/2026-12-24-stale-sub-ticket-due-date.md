## 2026-12-24 — a sub-ticket created with a long-past due date is not scheduled

**Session type:** Fix (follow-up to #1530)
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1509-skip-stale-due-date-on-create`

Vijit's G-1 on #1530: because the scheduler now fires any row written after its due date at once, a ticket created
with an old due date would fire overdue at once, and a bulk import of historical tickets would fire thousands.

### What the code showed

The import scenario cannot happen through the engine. `createEntity`, `bulkCreateEntities` and every edit path
refuse a past due date (`validateDueDateOnCreate` with a 15-second grace, `validateDueDateEdit`). The one path with
no such check is the sub-ticket path (`createChildRelation`), which checks that a due date exists but not that it is
ahead. So that is the only path G-1 reaches.

### Done

- `packages/entity-engine/src/child-relations.ts`: a sub-ticket's due date is scheduled only if it is no more than 48
  hours past.
- `STALE_DUE_DATE_THRESHOLD_MS` now lives in `packages/entity-engine/src/engine.ts` and is exported; the worker's
  scheduler imports it and re-exports it, so its own test still finds it.
- `apps/api/tests/isolation/due-date-scheduling.isolation.test.ts`: two cases, a date 10 days past writes no row and
  a date 1 day past still does. The first fails on the old code.
- `docs/specs/due-date.md`: R4's sub-ticket line, T17 and B6.

### Left as decided

- Restore keeps firing overdue at once, so restoring an old archive with many past-due descendants fires them all
  together (S-2 on #1530). The changelog says so.
- Refusing a past date on the sub-ticket path, as create does, would be the stricter fix. It changes what the API
  accepts, so it is left to the owner.
