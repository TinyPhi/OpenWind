# 2026-12-09 — line items: the row editor and the read-only table (T6, T7)

Built off `main`, not on top of #1321 (the engine wiring, still in review): the components need only `@platform/line-items` (merged) and the shapes in the spec's §I, and the "no stacked PRs" rule rules out depending on an unmerged branch.

- `LineItemsEditor` (rows in, rows out; the server's row `id` is kept on edit, move and keep, a new row has none) and `LineItemsView` (the read shape), plus formatting helpers and styles. Rows are `fieldset` cards on an auto-fit grid, so a phone gets one stacked column and a desktop several per line; there is no table element.
- Strings for both in all 11 locales; the completeness test passes.
- 17 tests: add, edit (an emptied cell is removed, not stored as ""), keep the id, move, remove, enum options, computed cells are `output` elements and never sent, retired columns hidden, totals equal `computeTable`'s, errors point at row and column with `aria-describedby`, the row limit, read-only mode, and the view including the "differs from items total" hint. Can it fail: showing retired columns fails two; writing a computed cell into a new row fails one.
- **Not done:** the form wiring, record page and field builder (T8, T9); the stale-write message (R13) with unsaved rows kept; the phone audit (T11). The 44px height and the no-sideways-scroll layout come from the CSS and were not measured on a phone; that is T11. Nothing renders these components, so there is no user-visible change.
