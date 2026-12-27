## 2026-12-27 — date fields show the day that was entered (issue to be filed)

**Session type:** Bug fix
**PR:** to be raised
**Branch:** `fix/PLAT-TBD-date-only-fields`

### Done

- A `date` field holds a plain `YYYY-MM-DD`, but the ticket page and the board card read it as midnight UTC. West of UTC
  that showed the day before, and in India the ticket page added a false "5:30 AM".
- `formatDateOnly` in `lib/format.ts` reads it as a local day; both screens use it. `datetime` fields are unchanged.
