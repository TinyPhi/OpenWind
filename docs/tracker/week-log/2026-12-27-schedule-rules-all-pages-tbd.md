## 2026-12-27 — every schedule rule is listed, not only the first 20

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-schedule-rules-all-pages`

### Done

- The Schedule Rules page asked for the list once, with no limit, and ignored `meta.nextCursor`. The API answers 20
  rules, oldest first, so the 21st rule was saved and never appeared. The page now reads every page.
- The loop is in `lib/fetch-all-pages.ts` (100 rows a request). A failed later page fails the whole load, so the
  screen shows the load error instead of a list that is silently short.

### Good to know

- A "Load more" button, as on the rule's execution history, was not used: the newest rule is on the last page, so a
  rule you just saved would still seem to be missing.

### Not done

- The team picker in the rule form, and the other admin lists with the same cut, are a separate change.
