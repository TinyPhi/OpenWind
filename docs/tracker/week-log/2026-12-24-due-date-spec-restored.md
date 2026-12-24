## 2026-12-24 — The due-date spec is back, checked against the code

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-due-date-spec`

Seven source files and one migration cite `docs/specs/due-date.md`, which the #619 docs restructure deleted. The
specs index already listed it under "Specs still cited by code". This restores it.

### Done

- **`docs/specs/due-date.md`:** recovered from git (`94fbaa2^`) and brought up to date by reading the code, not by
  copying. New since the original: the "approaching" signal and who it notifies, the validation and mandatory rules (a
  due date is required on create, never cleared, a changed value must not be in the past), the dashboard definitions of
  overdue, the 48-hour stale rule in the scheduler, and what archiving does to a queued job (it stays queued and the
  fire-time check ignores it, where the original said it was removed).
- **`docs/specs/README.md`:** `due-date` moves from "Specs still cited by code" to the Implemented table.

### Good to know

- Five gaps are written down in the spec's §B. The first three are filed (#1501, #1502, #1503); none is built:
  1. Sub-tickets store a due date but schedule nothing, so they never fire overdue or approaching (the child path does
     not call the engine's reschedule helper).
  2. Restoring an archived ticket does not schedule again (a known limit of the original, still true).
  3. The overdue worker is not idempotent on a manual replay, which the original spec claimed.
  4. The overdue trigger is not offered in the automation wizard, and no seeded module uses it.
  5. Code comments cite `ui-feature-checklist-and-rules.md §2.8`, which is not in the repository.
- The criteria in §R describe what the code does and were read from it, not run. The existing tests name most of these
  behaviours, and the spec does not claim a test for each.
