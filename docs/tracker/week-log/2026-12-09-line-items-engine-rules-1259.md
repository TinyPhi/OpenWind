# 2026-12-09 — Line-items field, Phase 1 slice 1: the engine's rules (#1259)

ADR-026 was accepted on 2026-12-08 and merged on main with #1287; the evaluator package merged in #1294. This is the first slice of the engine work, split so nothing becomes user-visible until the whole of Phase 1 is in: `line_items` is **not** in `FIELD_TYPES` and no route or engine path calls the new code, so no half-built field can be created.

## Done

`packages/entity-engine/src/line-items-field.ts`, pure functions over plain data (tested without a database); entity-engine now depends on `@platform/line-items` and the dependency table in CLAUDE.md says so.

- **Definition:** `parseLineItemsConfig` returns the validated config or a `ValidationError` naming each offending column.
- **Column changes (R16):** `columnChangeProblems` / `assertColumnChange`. Always allowed: label, retired flag, `compute`, `decimals`, `options`, min and max, totals, `maxRows`, a new optional column. Never: a column's type. When rows may exist: not removing a column (retire it), not making a column required. Spec R16 names "a new column"; making an existing optional column required is refused too, because rows already stored would no longer be valid.
- **Writes:** `prepareLineItemsWrite` validates with the package, keeps the id of a known row, gives a new row a server id, refuses an id the table does not have and a repeated id (so a client never chooses an id and ids are not reused), carries values of retired columns over when a row is rewritten, stores no empty cells and stores an empty table as `null`.
- **Revision:** a table's revision is 0 until its first write, then goes up by exactly one per accepted write (`withBumpedRevs`); `assertExpectedRevs` gives `EXPECTED_REV_REQUIRED` (422) for a missing one, reported before `STALE_WRITE` (409, with the current revision) for a mismatch. The two error codes are added to `EntityErrorCode`; the HTTP mapping comes with the wiring.
- **Reads:** `readLineItems` (rows with computed cells, count, totals, revision; retired columns not shown) and `summarizeLineItems` (count and totals, no rows).
- **Audit and events:** `lineItemsChange` gives old and new row count and totals plus a row-level diff by id listing only the cells that changed; over 3,500 bytes it falls back to counts with `truncated: true`, so an entry stays small however many rows are replaced (R10).

## Checked

- 37 tests in `line-items-field.test.ts`, including the owner's example (11 pieces, 31,100). entity-engine: 348 tests pass, typecheck and lint clean; `pnpm dep:check` clean.
- Can it fail: an unknown row id accepted, a revision raised by 2, a retired value dropped on rewrite, the audit size cap removed, and a type change allowed each fail tests. File restored byte-identical each time.

## Next slices of #1259

2. Wire into the engine: create and update (row lock, `expectedRevs`), get and list shapes, transitions, the `requires_fields` check, search; map the two error codes to 422 and 409.
3. Routes and surfaces: `create-field` and `update-field` definition checks, third-party `workflow-fields`, export; register `line_items` in `FIELD_TYPES`; isolation, analytics-role and payload tests; `/security-review`.
