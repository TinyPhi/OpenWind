## 2026-12-26 — tests that a lookup never copies a line-items table (#1338, engine S4)

**Session type:** Test
**PR:** the one that references #1338 (engine S4 only; the checklist stays open)
**Branch:** `fix/PLAT-1338-lookup-never-copies-table`

### Done

- A lookup that names a line-items table shows nothing, whether the table was never written, has rows or was
  emptied. The code already did this: a table with rows is recognised by its revision entry, and the other two
  have no value. No test in `lookup-resolver.test.ts` covered it, nor a lookup that names the revision map.
