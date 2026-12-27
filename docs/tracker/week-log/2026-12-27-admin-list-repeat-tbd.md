## 2026-12-27 — admin lists no longer repeat a row on the next page

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-admin-list-repeat`

- The lists of labels, services, teams, notification policies and schedule rules look up the cursor's row and ask for the
  rows after its `created_at`. The time was read as a JavaScript date, which drops the microseconds, so the cursor's
  own row still counted as "after" and came back as the first row of the next page.
- The time is now read as text and compared as `timestamptz`, as `queryAuditLog` does (#878, #993).

- The engine's lists of sub-tasks, linked tickets and record types had the same bug through their encoded cursor. They
  now sort and compare by whole milliseconds, as `listEntities` does. Old cursors still work.

**Checked, not affected:** on-call schedules and schedule executions. Their times are written from JavaScript dates, so
the column holds no microseconds.

**Run on a real Postgres:** `admin-list-cursor.isolation.test.ts`, 8 passed. On the old engine code, the three engine lists
never ended when read one row at a time.
