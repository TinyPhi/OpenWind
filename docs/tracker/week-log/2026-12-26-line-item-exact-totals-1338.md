## 2026-12-26 — line-item totals and computed cells show every digit (#1338)

**Session type:** Bug fix
**PR:** the one that references #1338 (this item only; the checklist stays open)
**Branch:** `fix/PLAT-1338-exact-line-item-totals`

Refs #1338. Follow-up from #1623 (editor S3), which did this for the cells people type.

### Done

- `computeTable` works in exact decimals but gave its results only as JS numbers, exact to about 15 digits, so a
  line of `1234567890123456.78` plus `0.01` could show a total that is not their sum. It now also returns
  `exact`: the same computed cells and totals as decimal text. The numbers are unchanged.
- The row editor shows the exact text.
- The read-only table gets numbers from the API, but the stored cells as they are, so it computes the exact text
  from them again. Where that does not give the number the server sent, the server's value is shown.
- The "differs from the items total" hint compares two text amounts to the last digit. An amount stored as a
  number, as a currency field does today, is compared as a number, so digits it cannot hold are not a difference.
- Checked, no change needed: the row diff in audit entries and events, and the "row came back unchanged" check,
  compare the stored values, so a change in only the last digit is found. Tests now pin this.

### Not done

- The API, list summary, audit entries and events still carry computed cells and totals as numbers, as the spec
  documents (`totals: { <column>: number }`). A list or an audit entry carries no rows to compute from, so
  a very long total stays rounded there. Exact text on the wire is a spec change for the owner to decide.
- A cell sent as a JSON number (not text) of more than 15 digits is already rounded when the request is parsed,
  and is accepted. The editor sends text, so it is not affected.

### Good to know

- The field type is switched on per tenant (`tenant_settings.line_items_enabled`, #1477), so the rounded numbers on
  the wire can already reach a tenant that has it.
- `LineItemsEditor` and `LineItemsView` are not on a page yet, so this fix shows once a record form or page uses them.
- Browsers older than Chrome 106, Firefox 116 and Safari 15.4 still round long text, as noted in #1623.
