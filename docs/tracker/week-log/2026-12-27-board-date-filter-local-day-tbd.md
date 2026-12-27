## 2026-12-27 — the board's date filter matches the chosen day (issue to be filed)

**Session type:** Bug fix
**PR:** to be raised
**Branch:** `fix/PLAT-TBD-board-date-filter-local-day`

### Done

- The board's date filter read the chosen day as midnight UTC and compared it with local days, so west of UTC it listed
  the records of the day before. It now reads the chosen day as a local day. East of UTC nothing changes.
