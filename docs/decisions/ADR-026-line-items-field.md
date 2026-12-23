# ADR-026: Line-items field type — a table of rows inside a record

**Status:** Accepted (owner, 2026-12-08, as written: [owner decision on #1264](https://github.com/TinyPhi/OpenWind/issues/1264#issuecomment-7518945712))
**Date:** 2026-12-08
**Owner calls already made (2026-12-08, recorded on PR #1245):** Decision 1 (JSON in the record), Decision 5 (new zero-dependency package) and Decision 7 (per-table revision, mandatory). The owner then accepted the ADR as a whole, as written, on 2026-12-08, so the recommendations in the table of open questions below stand as decided. Implementation is tracked in #1259.
**Deciders:** Engineering Lead and project owner
**Related to:** ADR-001 (analytics role has no grant on `fields`), ADR-003 (field validation; Amendment 1 moves
formulas onto this ADR's grammar), ADR-004 (config-first), ADR-006 and ADR-021 (`__`-prefixed keys in `fields` are
reserved and client-unwritable), ADR-012 (third-party API), ADR-015 (erasure, retention), ADR-027 (reporting over
item lines), `docs/specs/line-items-field.md` and
`docs/specs/demo-packs.md` (N21–N23; both land with the demo-packs pull request and are not yet on `main`), `docs/specs/module-upgrade-workflow.md`
**Supersedes:** —
**Superseded by:** —
**Amended by:** Amendment 1 (2026-12-13, accepted 2026-12-14) and Amendment 2 (2026-12-23, accepted 2026-12-23), at the end of this document

> **Note (2026-12-23).** `docs/specs/line-items-field.md` and `docs/specs/demo-packs.md` are now on `main`. Implementation is tracked in #1259, still open.

---

## Context

### Problem

A record often needs a list of rows, each with several values, that add up: the items used in a
surgery and what to bill for them, the lines of an invoice or a purchase order, the claims on an
expense report. The platform has no way to hold that. Every module that needs it today either
types the total by hand or flattens the rows into text.

The case that forced the question is the kit-consignment demo pack, where "count what
was used, reconcile it, bill used items only" is the whole product promise. Eleven pieces in three
line types (1 plate at ₹18,500, 8 screws at ₹1,200, 2 locking screws at ₹1,500 = ₹31,100) cannot
be entered, shown or totalled by the platform today. The same gap exists in the invoicing,
procurement and reimbursements modules, each of which carries a single `amount`.

### Why the existing mechanisms do not fit

| Mechanism                          | Why not                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One record per item, plus a rollup | Entering 11 pieces means 11 create forms, each needing title, due date, remark and severity (mandatory-ticket-fields). `entity_ref` values create no link the record page shows. A type with no workflow can only be created by an admin. A rollup would add up records nobody can practically enter. |
| Child tickets                      | Same four mandatory values per child, a default cap of 10 children, and no place for quantity, lot or price.                                                                                                                                                                                          |
| Formula fields                     | JavaScript run by `isolated-vm`, which is neither installed nor declared in any `package.json`; the evaluator then returns `null` for every formula (ADR-003 open item EV-03). No module seed uses one.                                                                                               |
| A text box plus a typed total      | The total is typed by hand: exactly the error class the product is meant to remove.                                                                                                                                                                                                                   |
| Automation copying a total         | `set_field` writes a fixed value; it cannot read another field, computed or not.                                                                                                                                                                                                                      |

### Evidence (verified in the repository, 2026-12-08)

| Fact                                                                                                                                             | Where                                                                                                                      | Consequence                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `entity_fields.field_type` is plain `text`, no CHECK or enum                                                                                     | `packages/db/src/schema/entity-engine.ts:44`; no migration constrains it                                                   | A new type needs no migration.                                                                                          |
| Updating an entity reads, merges top-level keys and writes; there is no row lock and no version or precondition                                  | `packages/entity-engine/src/engine.ts` (merge near `merged`); locks exist only in workflow transitions and child relations | A table replaced as one value loses concurrent edits silently. Locking precedent exists, so adding one is conventional. |
| `listEntities` selects `fields` wholesale                                                                                                        | `engine.ts` list path                                                                                                      | A list page would carry every table in full.                                                                            |
| `entity.created` / `entity.updated` events and outbox rows carry `fields`; audit `changed[key]` copies old and new whole; there is no size guard | `automation-engine/src/event-schemas.ts`, `engine.ts`                                                                      | A 200-row table would be copied into events, outbox and audit on every change.                                          |
| The transition guard `requires_fields` treats only `null`, `undefined` and `""` as missing                                                       | `workflow-engine/src/engine.ts:493`                                                                                        | An empty array passes: "at least one row" would silently not be enforced.                                               |
| Keys starting with `__` are reserved; clients cannot write them, and the engine already keeps `__accessUsers` there                              | `validation/schema-builder.ts` (`isReservedFieldName`), `engine.ts`                                                        | A per-table revision can live in a reserved key the client cannot forge.                                                |
| `redactFields` replaces a `pii`/`financial` field's value wholesale, top-level only                                                              | `entity-engine/src/redact.ts`                                                                                              | A ready, consistent lever for hiding table contents from events and audit.                                              |
| `analytics_user` has no grant on `entity_instances.fields`                                                                                       | ADR-001, migration 0122                                                                                                    | Tables never reach Superset. Item-level analytics would need a future projection.                                       |
| `search_vector` is trigger-derived from the payload                                                                                              | migration 0024                                                                                                             | Cell values become searchable (useful: lot numbers).                                                                    |
| `user-erasure` scrubs `user_ref` values, access grants and event metadata by id                                                                  | `apps/api/src/services/user-erasure.ts`                                                                                    | No user-reference columns in v1 means no erasure change. Free text is not scrubbed, as for every free-text field.       |
| The third-party `workflow-fields` route returns `type` and `config` verbatim                                                                     | `apps/api/src/routes/third-party/workflow-fields.ts`                                                                       | Partners will see a new type.                                                                                           |
| Module upgrades are insert-only (lint allowlist)                                                                                                 | `docs/specs/module-upgrade-workflow.md`                                                                                    | An upgrade can never change an existing field's columns.                                                                |
| `admin-ui` depends only on `@platform/ui`; `entity-engine` is lint-restricted to `db`                                                            | `apps/admin-ui/package.json`, `eslint.config.mjs`                                                                          | Shared code needs a home that both may import.                                                                          |

### Constraints that shaped the decision

- Config-first (ADR-004): tenants define tables, not developers; no TypeScript in `modules/`.
- No new native dependency: the repo's supply-chain policy is enforced on the lockfile, and
  `isolated-vm` is a native addon with an unconfirmed fit for the Node version in use.
- A table must be enterable on a phone (the owner's demos are on phones).
- Money must be exact: a printed line sum must equal the printed total.
- The audit trail must stay useful for billing disputes and must stay bounded.

---

## Decision

### Decision 1 — A `line_items` field type; the table is a JSON array in the record's existing `fields`

Value shape `[ { id, <column>: value, … }, … ]` under `fields[<name>]`. No new table, so tenant
isolation (ADR-001 two layers), RLS, soft-delete, tenant purge and retention are inherited unchanged.
An **empty table is stored as absent (`null`)**, so `is_required` and the transition guard
`requires_fields` enforce "at least one row" with no change to the workflow engine.

### Decision 2 — Columns are defined per field by an admin

Each column has a `key`, `label`, `type` (text, number, currency, date, enum), optional
`required`/`options`/`min`/`max`/`decimals`, and an optional `compute` expression. Totals
(sum, count, min, max over a column) are defined on the field. Limits: ≤ 200 rows, ≤ 12 columns,
cell text ≤ 500 characters, payload ≤ 256 KB. **Not allowed in v1:** `entity_ref`, `user_ref` and
`file` columns (they pull in cross-tenant reference guards and user erasure).

### Decision 3 — Every row has a stable, server-assigned `id`

Edits keep the id; new rows get one; a client never chooses it; ids are never reused. This costs
one UUID per row and buys row-level audit, future per-row references and reconcile.

### Decision 4 — Computation: a closed arithmetic grammar, exact decimals, no JavaScript

Expressions allow numbers, column keys, `+ − × ÷`, parentheses, unary minus and `round(x, n)`.
Length ≤ 200, depth ≤ 8, only number or currency columns. A bad expression is rejected **when the
field is defined**, never at read time. Arithmetic uses scaled integers (BigInt) with one documented
rounding rule (half away from zero) applied per computed cell to the column's `decimals`; a total
sums the rounded cells, so printed lines always add up to the printed total. Division by zero or a
missing operand leaves that cell empty and never throws. Computed values are **never stored**.

### Decision 5 — One evaluator, in one new zero-dependency package

The browser must show live totals while a user edits; the server must compute on every read.
Both call the same code in a new package (working name `@platform/line-items`), with a shared
conformance set (≥ 60 cases) that must pass identically in both. The dependency rule changes from
"entity-engine → db only; admin-ui → ui" to "entity-engine → db, line-items; admin-ui → ui,
line-items; line-items → nothing". ESLint boundaries, `pnpm dep:check` and the CLAUDE.md table
change with it.

### Decision 6 — Reads: get returns rows and computed values; list returns a summary

Get: `{ rows (stored plus computed), rowCount, totals }`. List: `{ rowCount, totals }`, **no rows**.
Exports carry totals and a readable summary of rows. This bounds list responses regardless of table
size (≤ 200 bytes per field per record) and makes the cost of a page predictable.

### Decision 7 — Writes carry the table's own revision, under a row lock

Each table has an integer revision kept by the engine in the record's reserved key
`fields.__rev[<field>]` (starts at 1; incremented on every write to that table, including one that
empties it). The table's value stays a plain list, so `is_required` and the transition guard are
unaffected. A write that sets a line-items field must send `expectedRevs: { <field>: <rev> }`
beside `fields`. The write takes a row lock (`SELECT … FOR UPDATE`, as transitions and child
relations already do) and compares; **missing → 422 `EXPECTED_REV_REQUIRED`, mismatch → 409
`STALE_WRITE` with the current `rev`, nothing written either way.** Edits to any other field, and
state moves, never conflict. The admin UI turns the 409 into a plain message and keeps the user's
unsaved rows. Stable row ids (Decision 3) allow row-level operations later without a migration.

### Decision 8 — Audit, events and outbox carry a summary and a row-level diff, never the table

`changed[<name>] = { rowCount: {old,new}, totals: {old,new}, diff: { added, removed, changed } }`
where `diff` lists row ids and only the cells that changed. Its size follows the change, not the
table. For fields tagged `pii` or `financial`, `diff` is replaced by `"[REDACTED]"` using the
existing top-level rule; `rowCount` and `totals` stay. Default sensitivity of a new field is
`internal`.

### Decision 9 — Column changes after data exists are restricted

Allowed: label; add an optional column; retire (hide) a column; change `compute`, `decimals`,
`options`. Not allowed: change a key or a type; delete a column that holds data; make a new column
required; add a reference or file column. Retired values stay in the record. Computed columns
recompute on the next read, so changing `compute` never rewrites data. Because module upgrades are
insert-only, a module cannot alter an installed tenant's table columns; that is a paired migration,
and the upgrade guard's message says so.

### Decision 10 — Privacy and security posture

Tables sit in `fields`, which the analytics role cannot read (kept as an invariant with a test).
Cell values are searchable through the existing `search_vector`, bounded by the row cap. Free-text
cells are tenant content and are not scrubbed by user erasure (stated, as for every free-text
field). The grammar parser is fuzz-tested and `/security-review` is a gate for Phase 1.

### Decision 11 — Third-party API exposure

The type and its column config are exposed unchanged through `workflow-fields`, and the entity
routes accept and return the shapes above. This is additive; partners must tolerate an unknown
field type, and the change is noted in ADR-012's change log. Partner writes follow Decision 7.

### Decision 12 — The billed amount is a confirmed snapshot, not an automation copy

A currency field may declare `prefill: { from, total }`. Create and transition forms pre-fill it
with the live total; the person confirms or changes it (discounts and rate caps are real); what is
submitted is what is stored. No change to the automation engine.

### Decision 13 — The same grammar and package evaluate record-level formula fields

The existing `formula` field type has never produced a value (`isolated-vm` is not installed; see
ADR-003 Amendment 1). It is moved onto this ADR's grammar: an expression over the record's own number and
currency fields, evaluated by the same package, with the same exact-decimal arithmetic and the same
write-time validation. Differences from a table column: references are field names of the same entity
type, not column keys; the result is computed on read and never stored; the evaluator returns a value, an
empty result or an error code, so a caller can tell "no value" from "failed" (ADR-003 EV-03). Because the
package serves tables and formulas, `@platform/line-items` is a working name; reviewers may prefer a neutral
name such as `@platform/expressions` before the package is created.

> **Note (2026-12-23).** The package was created as `@platform/line-items` (`packages/line-items`).

---

## Alternatives considered

**A1. Rows as database rows (a `line_items` table).** The strongest alternative: row-level
locking, indexes, SQL aggregation and a direct route to analytics, with no JSON growth. Rejected for
v1 because it adds a tenant-scoped table (RLS, grants, purge, retention, erasure coverage,
analytics annotation, isolation tests) and a join on every list, for a feature whose first consumer
needs 3–20 rows per record. **Revisit when** a consumer needs item-level reporting, tables beyond a
few hundred rows, or cross-record queries over lines. Decision 3's row ids and Decision 6's summary
shapes make that migration additive.

**A2. Rollup over one-record-per-item.** Rejected: it does not solve entering the items (see
Context). Superseded the earlier demo-packs requirement R6.

**A3. Turn on JavaScript formulas (`isolated-vm`).** Rejected: a native addon of uncertain fit,
arbitrary-code risk, and not needed for arithmetic. The existing formula type moves to this grammar
instead (Decision 13).

**A4. Child tickets as lines.** Rejected: mandatory ticket fields per line, a 10-child default cap,
no typed columns.

**A5. A JSON text field the user edits by hand.** Rejected: no validation, no totals, no phone UI.

**A7. Guard on the record's `updatedAt`.** Rejected: `updatedAt` changes on every edit and every state move, so in a consignment flow a runner moving the case to "In surgery" would make the store keeper's table save fail although nobody touched a row. A per-table revision conflicts only on a real concurrent table change.

**A6. A second copy of the evaluator in the admin UI.** Rejected: two implementations of money
arithmetic drift; the conformance set is only meaningful against shared code.

---

## Consequences

### Positive

- The consignment flow's "count → bill used items" becomes real, and the same field serves invoicing,
  purchase orders and reimbursements by configuration.
- Money is exact and the audit answers "who changed which row".
- No migration, no new table, no new dependency.

### Costs

- A new package, a dependency-rule change and an admin-UI table editor (a real component, with a
  phone layout and translations in all 11 languages).
- A new write contract (`expectedRevs`) that partner clients must adopt when they write tables (the type is new, so no existing client is affected until it uses one).
- Some work is deliberately deferred (below); the ADR names it so nobody assumes otherwise.

### Risks and mitigations

| Risk                                     | Mitigation                                                         |
| ---------------------------------------- | ------------------------------------------------------------------ |
| Lost updates on concurrent edits         | Decision 7, with a two-writers test                                |
| Payload growth in lists, events, audit   | Decisions 6 and 8, with tests that no payload contains a row array |
| Server and browser totals disagree       | Decision 5, shared code and conformance set                        |
| Admin changes a column and corrupts data | Decision 9                                                         |
| Grammar parser becomes an attack surface | Closed grammar, limits, fuzz test, security review                 |
| JSON growth if tables get large          | Hard caps; A1 is the exit                                          |
| Reports wanted over item lines           | Deferred explicitly; needs its own projection and ADR              |

---

## Rollout and reversibility

No database migration is required (verified). The type is additive and unused until a field is
defined. If the type were ever removed, stored values remain valid JSON in `fields`. Phase order in
the spec: engine and package (with security review), then admin-UI editor, then the first consumer
(the kit-consignment module).

## Out of scope (this ADR)

Rollups over a table (aggregating across records); reference, user or file columns; nested tables; per-row
attachments; CSV or Excel import; showing a table total as a list or board column; field-level
locking after a state; analytics over lines (ADR-027); changing the automation engine; making existing
modules (Invoice, Purchase Order) adopt the field.

---

## Open questions for the human reviewer

### Question 1: Accept JSON-in-`fields` now with A1 as the stated exit?

**Status:** Decided (owner, 2026-12-08)

**Owner: yes (2026-12-08, recorded on PR #1245).**

### Question 2: Guard: per-table revision, required on every table write?

**Status:** Decided (owner, 2026-12-08)

**Owner: yes (2026-12-08, recorded on PR #1245).**

### Question 3: Shared package name and location, and who updates the dependency rule and CLAUDE.md.

**Status:** Decided (owner, 2026-12-08)

**Owner: new zero-dependency package (2026-12-08, recorded on PR #1245);** name `packages/line-items`, updated in the same PR as the package.

### Question 4: Default sensitivity `internal`, or `financial`?

**Status:** Accepted as written (owner, 2026-12-08)

`internal`; admins can raise it per field.

### Question 5: Row cap 200 and payload cap 256 KB: right numbers?

**Status:** Accepted as written (owner, 2026-12-08)

Yes for v1; revisit with data.

### Question 6: Allow `entity_ref` columns in a later version?

**Status:** Accepted as written (owner, 2026-12-08)

Not in v1; revisit when a second consumer asks.

### Question 7: Export format.

**Status:** Accepted as written (owner, 2026-12-08)

Totals as columns plus one text cell per record; a second sheet of rows in Excel.

### Question 8: Accept that item-level analytics is out of scope and is designed in ADR-027?

**Status:** Accepted as written (owner, 2026-12-08)

Yes; ADR-027 (Proposed) records the projection. State it in the module docs.

---

## Amendment 1 (2026-12-13): a column may carry its own sensitivity

**Status:** Accepted (owner, 2026-12-14, as written: [owner decision on #1364](https://github.com/TinyPhi/OpenWind/pull/1364#issuecomment-7679652709)). Drafted 2026-12-13 at the owner's choice of option B. The one open question, whether the total of a redacted column stays visible, was answered **keep**, as Decision 8 already keeps `rowCount` and `totals` for a tagged table.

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

---

## Amendment 2 (2026-12-23): a locked column, and conditions over every row

**Status:** Accepted (owner, 2026-12-23: approval is acceptance; [decision comment](https://github.com/TinyPhi/OpenWind/pull/1459#issuecomment-7999687776)), with [owner's answers](https://github.com/TinyPhi/OpenWind/pull/1459#issuecomment-7998062281). Drafted at the owner's instruction from decision D6 of the inspection module spec (PR #1442). Nothing here is built yet.

**Amends:** Decision 2 (column definition), Decision 9 (column changes after data exists) and the transition condition contract of ADR-002.

### Context

A line-items table can hold a checklist: each row is one thing to check, answered by a field worker on a phone. Two gaps show up as soon as the table is used that way.

- **Anyone who can write the table can rewrite the question.** A worker who may answer a row can also change its `item` text or its `expected_max`. The audit diff records it and a supervisor can see it, but nothing prevents it.
- **Nothing makes the worker answer every row.** A transition cannot require that every row has a result, so "submit" works with half the table blank. Only the client checks it today.

Both were accepted for the first phase of the inspection module, with an amendment owed before its mobile client ships. This is that amendment. The range check (a reading within its limit implies pass) is not part of it: the grammar of Decision 4 has no comparison and this amendment does not add one.

### Decision B1 — a column may be locked

Decision 2's column definition gains an optional `locked: true`. Once a row exists, a locked cell can be changed only by a user with the `admin` role. A locked cell may be set when its row is created, by a template or by the system. A write that changes a locked cell without that right is refused with a typed error that names the row and the column, and never repeats the cell's value: for a column at `pii` or `financial` sensitivity (Amendment 1) the message carries the column key only. Absent means the column is not locked, as today. Removing a row that holds a locked cell counts as changing it and is refused the same way for a non-admin; a new row may set its locked cells when it is created (owner decision, Q-A2).

Because the check needs the previous rows and the actor's roles, it is a separate step from row validation, run in the entity-engine write path where the previous value and revision are already read. That path does not receive the actor's roles today; passing them in is part of the work.

### Decision B2 — changing a column's lock after data exists

Decision 9 allows `locked` to be turned on or off at any time, because it does not touch stored values. The change is written to the definition-edit audit, as a sensitivity change is (Amendment 1, Decision A3). Rows already written are not rewritten.

### Decision B3 — two transition conditions: every row and some row

The transition condition language gains two operators, `every_row` and `some_row`, over one table field:

`{ op, field, column, test: { op, value } }`, where `test.op` is one of `eq`, `neq`, `in` and `not_empty`.

- `every_row` is true when the test holds for every row. It is **false for an empty table**: there is no vacuous pass. An optional `minRows` raises the number of rows required: with `minRows: 3`, at least three rows must exist and every one must pass the test, so a table of two passing rows is still false.
- `some_row` is true when the test holds for at least one row, so it is false for an empty table too.
- The test reads the stored cell. A computed column is not stored (Decision 9: it recomputes on read), so a condition that names a computed or an unknown column is refused when the workflow is saved.

### Decision B4 — automation rules do not get the operators in this amendment

Transitions and automation rules evaluate with one evaluator, but each has its own write-time schema with its own list of operators. B3 adds the operators to the evaluator and to the transition schema only. An automation rule that uses them is refused at save, with a message that says so. Extending the rule schema is a separate, small change that waits for a rule that needs it.

### Decision B5 — what stays as it is

Decision 7's per-table revision guard, the audit redaction of Decision 8 and Amendment 1, and the closed grammar of Decision 4 are unchanged. A locked column is not hidden from anyone who can read the table. A definition without `locked` and a workflow without the new operators behave exactly as they do today.

### Consequences

- No migration: the lock lives in the field's config JSON and the conditions live in the workflow config. The type is not yet enabled in production (the build is #1259), so no stored data needs checking.
- Both changes are additive, but they reopen two accepted contracts: the column property set of Decision 2 and the transition condition operator list. The new operators carry a compile-time drift guard in the transition schema, like the existing ones.
- The lock is advisory against an admin by design. An admin can change a locked cell, and the audit diff records who did.
- Work and tests: the column property set in `packages/line-items`; a locked-change check called from the entity-engine write path, with the actor's roles passed in; the two operators in `packages/workflow-engine` and in the transition condition schema; the transition editor's labels in every locale. Tests: a locked cell change is refused for an agent and allowed for an admin; removing a locked row, or removing it and adding one with the same text, is refused for an agent; template-created rows may set locked cells; `every_row` with all, some and no rows answered and with an empty table; a condition on a computed column is refused at save; an automation rule that uses the operators is refused at save; the schema drift guard.

### Open questions

**Q-A1: should "locked" be a column property, or a field-level role rule?** Status: answered (owner, 2026-12-23). A column property, as B1 says, so the lock travels with the table definition.

**Q-A2: does removing or adding a row count as changing a locked cell?** Status: answered (owner, 2026-12-23). Removing a row that holds a locked cell is refused for a non-admin, and a new row may set its locked cells at creation. B1 says so.

**Q-A3: should automation rules get `every_row` and `some_row` too?** Status: answered (owner, 2026-12-23). No, only transitions for now, as B4 says. Revisit when an automation rule needs to read the rows of a table.

**Q-A4: may a workflow admin change a locked cell?** Status: open. Owner: the project owner. Trigger: before B1 is built, or when the first pack author needs to correct a locked item. B1 lets only the `admin` role change one, so the admin of an inspection workflow (ADR-006) cannot fix a typo in a checklist item. Recommendation: keep `admin` only for the first phase, because it is the narrower rule; the write path already knows the workflow admin role, so widening it later is small.
