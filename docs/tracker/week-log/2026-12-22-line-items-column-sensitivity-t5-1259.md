# 2026-12-22 — line-items column sensitivity, T5 (#1259)

- **What T5 found:** it asks for a per-column sensitivity control in the line-items field builder, and that builder does not exist. `docs/specs/line-items-field.md` T8 ("field-builder UI for columns and totals") is still open, and the entity-type field form has no sensitivity control for any field. Asked the owner; the answer was to build the control only.
- **Done (spec R6):** `ColumnSensitivityControl` (`apps/admin-ui/src/components/column-sensitivity-control.tsx`), a labelled select for one column.
  - It defaults to "Same as the table" (an undefined value, so the stored column carries no `sensitivity` key) and offers the four levels. It reports the chosen level, or `undefined`, and never a value that is not one of the four.
  - Its hint says what the level does (redacted in the audit and in partner reads, and so is a calculated column that uses it) and does not do (search still finds the text, erasure does not remove it). When the table itself is personal or financial it adds that every column is redacted whatever is chosen here.
  - Phone width: a native select, `width: 100%` and `min-height: 44px` (`.column-sensitivity-select` in `index.css`), and the hint wraps (`overflow-wrap: anywhere`).
  - Strings under `lineItems.sensitivity.*` in all 11 locales.
- **Not mounted anywhere:** the admin UI shows no change. The column builder (line-items-field T8) must put one control in each column's settings, pass `tableSensitivity` from the field's own level, and map `undefined` to "leave the key out". That is noted here because the T8 row in the other spec does not say it yet.
- **Tests:** 12 component tests (default and options, the levels match the package's list, each level reported, back to undefined, an unknown value never reported, disabled, ids per control, the hint text and the aria link, the table note for a personal or financial table and not otherwise, the stylesheet rules). Locale completeness passes. Whole admin-ui suite: 125 files, 1411 tests.
- **Negative controls:** reporting the raw select value fails 2 tests; dropping the table note fails 1; removing the width and height rule fails 1.
- **Not in this PR:** the builder itself (T8). T2 to T4 of this spec are in #1431, #1432 and #1433.
