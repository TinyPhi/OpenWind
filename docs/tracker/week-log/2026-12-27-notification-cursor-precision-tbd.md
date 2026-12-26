## 2026-12-27 — no notification is skipped between two pages

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-notification-cursor-precision`

- `GET /notifications` and `GET /admin/system-logs` put the last row's time in the cursor with milliseconds, while the
  column keeps microseconds. Rows of the same millisecond that belong after the page edge were never listed. The audit
  log had the same bug (#878, #993).
- Both now share `apps/api/src/lib/created-at-cursor.ts`: the time stays text with six decimals and is compared as
  `timestamptz`. The cursor keeps its form, and one handed out before the update still works.
- A cursor whose id is not a UUID now lists from the start, like any other malformed cursor. It used to end in a
  database error.

**Not run:** `notification-cursor.isolation.test.ts` needs a real database.
