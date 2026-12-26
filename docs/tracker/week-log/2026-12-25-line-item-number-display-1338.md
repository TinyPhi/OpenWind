## 2026-12-25 — line-item cells show every digit of a long number (#1338, editor S3)

**Session type:** Bug fix
**PR:** the one that references #1338 (editor S3 only; the checklist stays open)
**Branch:** `fix/PLAT-1338-line-item-number-display`

### Done

- A number or currency cell may hold up to 18 digits as decimal text. The UI turned it into a JS number first,
  which is exact only to about 15, so `99999999999999.99` would be shown as `99,999,999,999,999.98`. The text is
  now formatted as it is. Stored values were never affected.
- A cell holding only spaces shows a dash, like an empty one, instead of `0.00`.

### Good to know

- Browsers from before Chrome 106, Firefox 116 and Safari 15.4 turn the text into a number themselves, so they
  still show the old last digits, without an error. The `es2022` build target does not rule them all out.
- `LineItemsView` is not on a page yet; the checklist asks for this before the field type is switched on.
- Totals and computed cells are still JS numbers, because `computeTable` returns them so (`toNumber`), so a
  very large total can differ from its cells in the last digits. Showing those exactly needs `computeTable`
  to return exact values, and for the read-only view a change to the read shape of the API.
