## 2026-12-27 — the roster week stays Monday to Sunday across a clock change

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-roster-week-clock-change`

### Done

- The roster worked out its week, its seven days and the previous/next week by adding 24-hour days. In a week with a
  clock change the end was an hour off; after paging past an autumn change the page started on Sunday 23:00, so the
  day headings and the bars were a day out, and every later week stayed that way until a reload.
- They now use the file's own calendar-day helper (`addCalendarDaysLocal`, from #1162).
- The new test runs in Europe/Berlin over 25 October 2026, first checks that the zone took effect, and pages forward
  and back.

### Good to know

- The page still uses the browser's timezone, as before, not the organisation's.
