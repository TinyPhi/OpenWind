# Line-items column sensitivity

> Each column of a line-items table may carry its own sensitivity, so audit and partner reads redact only the sensitive cells instead of the whole table. The requirements for ADR-026 Amendment 1, accepted by the owner on 2026-12-14.

status: approved
created: 2026-12-13
updated: 2026-12-14

Related: [ADR-026](../decisions/ADR-026-line-items-field.md) (Decisions 2, 8, 9, 10), [line-items-field](line-items-field.md) (O11), #1259, #1338

The owner chose this design (option B, "per-column sensitivity") on 2026-12-13 and told the agent to put it into the ADR. The decision text is **ADR-026 Amendment 1, accepted by the owner on 2026-12-14** ([comment on #1364](https://github.com/TinyPhi/OpenWind/pull/1364#issuecomment-7679652709)): this spec holds the requirements and tasks, and the ADR holds the decisions, so the wording lives in one place.

---

## §G Goal

- An admin can mark one column of a table `pii` or `financial` without hiding the other columns.
- A table with an ordinary description column, a price column and a person's name no longer has to be tagged `pii` as a whole, which redacts every cell in the audit and in partner reads.
- No change for existing definitions, and no migration.

## §C Constraints

| constraint                      | value                                                                                                                                                                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| storage                         | columns live in the field's config JSON; one optional key, no migration                                                                                                                                                 |
| levels                          | the same four as a field: `public`, `internal`, `pii`, `financial`. Only `pii` and `financial` redact, as today.                                                                                                        |
| a column can't weaken the field | a field tagged `pii` or `financial` redacts as a whole, exactly as Decision 8 says now                                                                                                                                  |
| type availability               | `LINE_ITEMS_FIELD_ENABLED` is false: no data exists, so nothing needs migrating                                                                                                                                         |
| out of scope                    | search (Decision 10, accepted 2026-12-13: cell text is searchable and `pii` does not hide it), user erasure (free text is not scrubbed), the analytics role (no grant on `fields`), a rows export (summary only, #1259) |

## §I Interfaces

- Column definition gains optional `sensitivity` (one of the four levels). Absent means "same as the table".
- `packages/line-items` (pure, no dependencies) gains `redactedColumnKeys(definition, fieldSensitivity)`: the set of column keys whose cells must be redacted. Everything below uses it, so the rule lives in one place.
- A column is redacted when its own level is `pii` or `financial`, **or** its table's level is, **or** it is a computed column that references a redacted column (directly or through another computed column).

## §R Requirements

R1: a column may carry a sensitivity, validated when the field is defined.
✓ An unknown level is rejected at definition. A definition without the key behaves as today.

R2: a computed column is never less sensitive than its inputs.
✓ `line_total = qty × unit_price` with `unit_price` financial is redacted as well; a chain of computed columns carries it through.

R3: the audit diff redacts the cells of redacted columns and keeps the rest.
✓ For a table that is not itself tagged, `diff` keeps row ids and every changed cell, with the value of a redacted column replaced by `"[REDACTED]"` (the cell's key stays). `rowCount` and `totals` stay, as Decision 8 says.
✓ For a table tagged `pii` or `financial`, `diff` is `"[REDACTED]"` as a whole, as today.

R4: third-party reads redact the same cells.
✓ A get returns every row with its id and its unredacted cells, and `"[REDACTED]"` for each redacted column's cell. A table tagged `pii` or `financial` is redacted as a whole, as today. A list returns the summary (count, totals), unchanged.

R5: a column's sensitivity can change after data exists, and the change is audited.
✓ Either direction is allowed (it does not touch stored values) and is written to the definition-edit audit, as a field's sensitivity change is. Entries already written are not rewritten.

R6: the field builder says what the level does and does not do, where it is chosen.
✓ The control defaults to "Same as the table". Its hint says a `pii` or `financial` column is redacted in the audit and in partner reads, and is still found by search and not scrubbed by erasure.

## §V Invariants

- Redaction is decided on the server from the stored definition, never from the client.
- A column never weakens its table's level, and a computed column is never less sensitive than any column it references.
- Redaction replaces values and keeps keys and row ids, so a reader can still tell that a cell exists.
- A definition with no `sensitivity` on any column redacts exactly what it redacts today.

## §T Tasks

T0, T1 and T5 are done (T5 as a control only, not yet mounted: it waits for the column builder, line-items-field T8). T2 (#1431), T3 (#1432) and T4 (#1433) are in review; T2 and T3 need `/security-review` before they merge.

| id  | task                                                                                                    | phase | status           | depends |
| --- | ------------------------------------------------------------------------------------------------------- | ----- | ---------------- | ------- |
| T0  | owner accepts ADR-026 Amendment 1 and answers Q1                                                        | 0     | done 2026-12-14  | —       |
| T1  | `sensitivity` on the column schema; `redactedColumnKeys` with the compute rule; unit and fuzz tests     | 1     | done 2026-12-22  | T0      |
| T2  | audit diff: redact cells of redacted columns; isolation test with a financial column and a computed one | 1     | todo             | T1      |
| T3  | third-party read: redact the same cells; test through the real route                                    | 2     | todo             | T1      |
| T4  | definition edit: allow and audit a column's sensitivity change                                          | 2     | todo             | T1      |
| T5  | admin-ui builder control and hint (R6), phone width                                                     | 3     | built 2026-12-22 | T4      |

phase gate: tests of the phase pass before the next; `/security-review` before T2 and T3 merge, because they decide what leaves the system.

## §B Open questions

- **Q1. Totals of a redacted column.** Decision 8 keeps `rowCount` and `totals` visible for a tagged table. This spec keeps that for a redacted column too (so a financial column's total still shows in the audit and in partner list reads). The alternative, redacting a redacted column's total as well, would make the summary of an invoice table useless to a partner. **Decided (owner, 2026-12-14): keep totals visible**, for one rule everywhere.

---

## The decision text

ADR-026 **Amendment 1 (2026-12-13, accepted 2026-12-14)**, at the end of [`docs/decisions/ADR-026-line-items-field.md`](../decisions/ADR-026-line-items-field.md): Decisions A1 (a column may carry a sensitivity; it never weakens its table; a computed column inherits), A2 (redaction per cell), A3 (changing a column's sensitivity after data exists) and A4 (what stays as it is).
