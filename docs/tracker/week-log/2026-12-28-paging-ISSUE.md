# 2026-12-28 — lists show every row once (#ISSUE, PR #PULL)

- **Rows missing in the admin UI.** The admin lists are paged oldest first, and the UI read only the first page: 20
  schedule rules, 50 teams, services, notification policies or labels. Newer rows were saved but not shown. The pages
  and the team and label pickers now read every page through `apps/admin-ui/src/lib/fetch-all-pages.ts`. A failed page
  fails the whole load, so a list is never silently short.
- **Rows skipped by "Load more".** The cursors of `GET /notifications` and `GET /admin/system-logs` held milliseconds
  while `created_at` holds microseconds. The time now travels as text with six decimals
  (`apps/api/src/lib/created-at-cursor.ts`), as in the audit log. Older cursors still work. A cursor with a malformed id
  lists from the start.
- **Rows repeated on the next page.** The same loss of precision, on lists sorted oldest first. The five admin lists
  above compare the full time. The engine's lists of sub-tasks, linked records and record types sort and compare by
  whole milliseconds, as `listEntities` does.
- **Not changed:** `GET /workflows` (100 rows, `offset` instead of a cursor) and its pickers; the record type picker of the
  automation trigger; the roster's own limit of 100 schedules a team.
- `admin-list-cursor` and `notification-cursor` in `apps/api/tests/isolation/` check the page edges on a real Postgres.
