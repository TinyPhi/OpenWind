## 2026-12-24 — an outbox index for the due-date and SLA checks, and four review comments

**Session type:** Follow-up
**PR:** the one that carries this file
**Branch:** `perf/PLAT-outbox-instance-index`

Vijit's reviews of #1509 and #1510 (G-1 on both) said the new "already written" queries read the tenant's
whole outbox, because no index covers `payload ->> 'instanceId'`. They approved both, so this is the follow-up.

### Done

- **Migration `0188`:** `outbox_events_instance_idx` on `(tenant_id, event_type, (payload ->> 'instanceId'))`, with
  a down block, `lock_timeout` and a `-- Locking:` comment. The Drizzle schema declares the same index.
  It is not partial on `event_type`: the queries bind the type as a parameter, and a partial index is not
  used for a parameter the planner has not fixed.
- **`apps/worker/tests/isolation/outbox-instance-index.isolation.test.ts`:** on a real Postgres, with sequential
  scans off, the plan for the overdue check, the approaching check, the SLA newer-stay check and the
  reschedule update each uses the index. All five tests fail with the index dropped.
- **Comments only:** the `dueDate` string-compare assumption in both due-date workers (#1509 S-3), the
  one-row-per-stay assumption in the SLA breacher (#1510 S-1), and the template link to
  `module-upgrade-workflow.md` (#1512 S-2).

### Good to know

- **The import cycle in #1509 S-2 is not real for `archive.ts`.** `engine.ts` does not import `archive.ts`; only
  `index.ts` does. A cycle between `engine.ts` and `child-relations.ts` does exist, but it predates #1509 (the
  file already imported from `engine.js`). I tried moving `rescheduleDueDate` into its own module, saw it removed
  no cycle, and reverted it.
- Not done, by choice: #1510 S-2 (`>=` with an id check on the timestamp). It changes the query, and two rows for one
  stay cannot happen today.
- Still open: #1509 S-1 (a ticket restored after its due date never fires an overdue event) is the owner's call.
- Building the index pauses event writes for one table scan. `CREATE INDEX CONCURRENTLY` is not possible in this
  runner (db-conventions).
