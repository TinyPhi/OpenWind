## 2026-12-27 — admin lists and their pickers show every row, not only the first 50

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-admin-lists-all-pages`

### Done

- Teams, services, notification policies and labels are read in pages of 50, oldest first, and the UI took only the
  first page. The 51st team was saved and then missing from the Teams page and from every team picker.
- The pages now follow `meta.nextCursor` to the end: Teams, Services, Notification Policies, the roster's team list,
  the team pickers of both ticket forms, the schedule-rule form and the automation ticket template, and the label
  picker on a ticket.
- The loop is in `lib/fetch-all-pages.ts`. It is the same file as in the Schedule Rules list fix, so the two branches
  merge in any order.

### Not done

- `GET /workflows` is a different case (100 rows, `offset` instead of a cursor); its pickers are unchanged.
- The roster's own week list still stops at 100 schedules a team and says so on screen.
