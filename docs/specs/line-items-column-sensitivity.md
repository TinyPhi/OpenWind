# Line-items column sensitivity

> Each column of a line-items table may carry its own sensitivity, so audit and partner reads redact only the sensitive cells instead of the whole table. Draft of an ADR-026 amendment, for the owner to accept.

status: draft
created: 2026-12-13
updated: 2026-12-13

Related: [ADR-026](../decisions/ADR-026-line-items-field.md) (Decisions 2, 8, 9, 10), [line-items-field](line-items-field.md) (O11), #1259, #1338

The owner chose this design (option B, "per-column sensitivity") on 2026-12-13. The ADR is the owner's file: the text under "Proposed ADR-026 amendment" below is written to be pasted in as Amendment 1, and nothing here changes the ADR.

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

Not started. They begin when the owner has accepted the amendment.

| id  | task                                                                                                    | phase | status | depends |
| --- | ------------------------------------------------------------------------------------------------------- | ----- | ------ | ------- |
| T0  | owner accepts the wording below and pastes it into ADR-026 as Amendment 1                               | 0     | todo   | —       |
| T1  | `sensitivity` on the column schema; `redactedColumnKeys` with the compute rule; unit and fuzz tests     | 1     | todo   | T0      |
| T2  | audit diff: redact cells of redacted columns; isolation test with a financial column and a computed one | 1     | todo   | T1      |
| T3  | third-party read: redact the same cells; test through the real route                                    | 2     | todo   | T1      |
| T4  | definition edit: allow and audit a column's sensitivity change                                          | 2     | todo   | T1      |
| T5  | admin-ui builder control and hint (R6), phone width                                                     | 3     | todo   | T4      |

phase gate: tests of the phase pass before the next; `/security-review` before T2 and T3 merge, because they decide what leaves the system.

## §B Open questions

- **Q1. Totals of a redacted column.** Decision 8 keeps `rowCount` and `totals` visible for a tagged table. This spec keeps that for a redacted column too (so a financial column's total still shows in the audit and in partner list reads). Recommended: keep, for one rule everywhere. The alternative, redacting a redacted column's total as well, makes the summary of an invoice table useless to a partner. Owner to confirm.

---

## Proposed ADR-026 amendment

Written for the owner to paste at the end of `docs/decisions/ADR-026-line-items-field.md`, with the line `**Amended by:** Amendment 1 (2026-12-13), at the end of this document` added under the header, as ADR-001 to ADR-003 do. The date and the Status line are the owner's to set when accepted.

```markdown
## Amendment 1 (2026-12-13): a column may carry its own sensitivity

**Status:** Proposed (drafted 2026-12-13 at the owner's choice of option B; accepted when the owner records it).

**Amends:** Decision 2 (column definition), Decision 8 (audit redaction), Decision 9 (column changes after data exists) and Decision 10 (privacy posture). Specified in `docs/specs/line-items-column-sensitivity.md`.

### Context

Decision 8 redacts a tagged table as a whole, because a table is one field and a field has one sensitivity. A table that needs one personal or financial column (a person's name, a price) would have to be tagged as a whole, which hides every cell from the audit and from partner reads and makes the table useless to those who need it.

### Decision A1 — a column may carry a sensitivity

Decision 2's column definition gains an optional `sensitivity`, with the same four levels as a field (`public`, `internal`, `pii`, `financial`). Absent means the column follows its table. Only `pii` and `financial` redact, as for a field.

A column can never weaken its table: a table tagged `pii` or `financial` is redacted as a whole, exactly as Decision 8 says. A computed column is redacted when it references a redacted column, directly or through another computed column, so a computed total of a price cannot reveal the price.

### Decision A2 — redaction is per cell

For a table that is not itself tagged, Decision 8's `diff` keeps row ids and every changed cell and replaces the value of a redacted column's cell with `"[REDACTED]"`; the cell's key stays. `rowCount` and `totals` stay, as Decision 8 says, including the total of a redacted column. Third-party reads redact the same cells and keep row ids and the other cells. Ordinary in-app reads are not redacted, as for ordinary fields. The rule is one pure function in the shared package, so the audit and the partner API cannot disagree.

### Decision A3 — changing a column's sensitivity after data exists

Decision 9 allows a column's sensitivity to change in either direction, because it does not touch stored values. The change is written to the definition-edit audit, as a field's sensitivity change is. Audit and event entries already written are not rewritten, as for a field.

### Decision A4 — what stays as it is

Search (Decision 10) still indexes cell text, and a `pii` or `financial` column is not hidden from it. User erasure still does not scrub free-text cells. The analytics role still has no grant on `fields`. The field builder says so where the level is chosen. A rows export is not part of this amendment.

### Consequences

- No migration: columns live in the field's config JSON, and a definition without the key behaves as it does today. The type is not yet enabled, so no data needs checking.
- One new rule to keep in one place (`redactedColumnKeys`), tested for the compute chain and for a table tagged as a whole.
- The #1338 idea of defaulting a table with any text column to `pii` is dropped: the default stays `internal` and the admin marks the sensitive columns.
```
