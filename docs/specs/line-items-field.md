# Line-items field

> A `line_items` field type: a table of rows inside one record, with admin-defined columns, per-row computed columns and column totals, editable on a phone. First use: the used-items count on a kit-consignment case; next: invoices, purchase orders, reimbursements.

status: draft
created: 2026-12-08
updated: 2026-12-08
reviewed: 2026-12-08 (spec-review against the code; blockers 1–3 and warnings 4–9 folded in below)
decided: 2026-12-08 (owner calls: storage = JSON in the record; stale-write guard = per-table revision, mandatory; shared code = new zero-dependency package)

Related: ADR-003 (field validation), ADR-004 (config-first), [demo-packs](demo-packs.md) (N21, N22; supersedes its R6 rollup), [mandatory-ticket-fields](mandatory-ticket-fields.md). Decisions taken with the owner 2026-12-08: safe built-in maths (no JavaScript), billed amount confirmed at the Billed step, first build = field + editor + stockist pack.

---

## §G Goal

- A record can hold an ordered table of rows (item, quantity, lot, price …) that users add, edit and remove in the create, edit and transition forms.
- Amounts and totals are computed (quantity × price, sum of amounts), never typed.
- At the Billed step the billed amount is prefilled from the live total; the person confirms or adjusts it; the confirmed value is what is stored.
- Works at 390px width.
- Closes demo-packs gap N22 (no way to enter or total used items) without the JavaScript formulas that do not run here (N21).

## §C Constraints

| constraint      | value                                                                                                                                                                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| gate            | new field type = entity-engine contract change → **human-written ADR before any code** (CLAUDE.md). This spec is its input; it does not replace it.                                                                                                                                            |
| stack           | entity-engine (type, validation, computation), Hono routes, admin-ui. No new service, table or dependency.                                                                                                                                                                                     |
| storage         | the rows are a JSON array in the record's existing `fields` column. No new table, so tenancy, RLS, audit and soft-delete are inherited.                                                                                                                                                        |
| computation     | closed arithmetic grammar only: numbers, column keys, `+ − × ÷`, parentheses, `round(x, n)`. No JavaScript, no `isolated-vm`. A bad expression is rejected when the field is defined, never at read time.                                                                                      |
| column types v1 | text, number, currency, date, enum. **Not** `entity_ref`, `user_ref` or `file` (they would pull in cross-tenant ref guards and user erasure).                                                                                                                                                  |
| limits          | ≤ 200 rows, ≤ 12 columns, cell text ≤ 500 chars, key ≤ 64 chars.                                                                                                                                                                                                                               |
| money           | computed in integer minor units, rounded half-up to the column's decimals; no floating-point drift in totals.                                                                                                                                                                                  |
| out of scope    | formulas or rollups over a table, entity_ref columns, nested tables, per-row attachments, CSV/Excel import, a total shown as a list/board column, field-level lock after a state, analytics/Superset exposure, changing the automation engine, an Invoice upgrade (follow-up by configuration) |

## §I Interfaces

Field definition (`entity_fields`, `field_type = "line_items"`):

```
config: {
  columns: [{ key, label, type: text|number|currency|date|enum,
              required?, options? (enum), min?, max?, decimals?,
              compute? : "qty * unit_price"  // makes the column read-only and derived
           }],
  totals: [{ column, aggregate: sum|count|min|max, label? }],
  maxRows?: number                            // default and ceiling 200
}
```

Stored value (`fields[<name>]`): `[ { <key>: <value>, … }, … ]` — computed columns are not stored.

Read shape (computed on every get/list/export, like lookup and formula):

```
fields[<name>] = { rev, rows: [ { …stored…, …computed… } ], rowCount, totals: { <column>: number } }
```

Write shape: the plain array above. Sending a computed column is a 422.

Row identity: every stored row carries a server-assigned `id` (UUID). A write keeps a row by sending its `id`; a row without one is new; an unknown `id` is a 422. Ids are never reused.

Concurrency: the revision of each table is kept in the reserved key `fields.__rev[<field>]` (an integer, starting at 1, incremented by the engine on every write to that table, including a write that empties it). The read shape includes `rev`. A write that sets a line-items field sends `expectedRevs: { <field>: <rev> }` next to `fields`. Missing → 422 `EXPECTED_REV_REQUIRED`; mismatch → 409 `STALE_WRITE` carrying the current `rev`; nothing is written either way. Creating a record needs no revision. The table value itself stays a plain list, so `is_required` and `requires_fields` behave exactly as for any other field.

List shape: `fields[<name>] = { rev, rowCount, totals }` (no rows). Get shape: as above with rows.

Audit and events: `changed[<name>] = { rowCount: {old,new}, totals: {old,new}, diff: { added: [rowId…], removed: [rowId…], changed: [ { id, <col>: {old,new} } ] } }`. When the field is tagged `pii` or `financial`, `diff` is replaced by `"[REDACTED]"` (existing rule, top-level only); `rowCount` and `totals` stay.

Prefill (on a currency field):

```
config.prefill: { from: "<line_items field>", total: "<column>" }
```

The create, edit and transition forms fill that input with the live total; the user may change it; what is submitted is what is stored.

Touch points found in the code (each must handle the new type): entity-engine `field-types.ts`, `validation/schema-builder.ts`, the export helpers; API `entity-types/fields/create-field.ts` (definition validation), `third-party/workflow-fields.ts` (partner schema), `services/user-erasure.ts` and `lib/ensure-user-refs.ts` (confirm no change needed because user_ref columns are excluded); admin-ui `components/field-input.tsx`, `lib/format.ts`, `pages/customer/record-detail.tsx`, create form, `pages/entity-types/detail.tsx` (field builder), `components/transition-modal.tsx`, `pages/records/workflow-records.tsx`, `pages/modules.tsx`; all 11 locale files.

## §R Requirements

R1: An admin can define a line-items field.
✓ the field builder offers columns (key, label, type, required, options, min/max, decimals, compute) and totals.
✓ rejected at definition time, with the offending column named: duplicate or invalid keys, more than 12 columns, a `compute` that names a missing or non-numeric column, a compute cycle, a total over a non-numeric column, an unparseable expression.
✓ an existing field cannot change type to or from `line_items`.

R2: Row values are validated on every write.
✓ each row is checked against the columns: type, required, min/max, enum membership, decimals, cell length.
✓ more than `maxRows` rows, an unknown key, or a value for a computed column → 422 naming the row and column.
✓ `is_required` on the field means at least one row; a transition's `requires_fields` can require it.

R3: Computed columns and totals are exact and deterministic.
✓ the same rows always give the same cells and totals, on get, list and export.
✓ `qty * unit_price` with qty 8 and price 1200.00 gives 9600.00; 0.1 + 0.2 style sums give exact decimals.
✓ division by zero or a missing operand leaves that cell empty; it never throws and never blocks the record.
✓ nothing computed is stored; changing a row changes the next read.

R4: Users edit rows on desktop and on a phone.
✓ add, edit, delete and reorder rows in the create, edit and transition forms.
✓ at 390px each row is a stacked card (labels above inputs), not a wide table; add-row and totals stay reachable; touch targets ≥ 44px.
✓ validation errors point at the row and column; a half-filled row can be removed.
✓ the on-screen layout never scrolls the page sideways.

R5: The record page shows the table.
✓ read-only table (cards on a phone) with the computed columns and a totals footer.
✓ when a stored value was prefilled from a total and the total has since changed, both are shown with a plain "differs from items total" hint.

R6: The billed amount is a confirmed snapshot.
✓ a currency field with `prefill` opens pre-filled with the live total in the create and transition forms.
✓ the person can change it; the stored value is exactly what was submitted.
✓ editing the table later does not change the stored amount.

R7: Changes are audited without bloating the log.
✓ every change to a line-items value writes the normal audit entry with the old and new row count and totals.
✓ the full before and after rows are recorded for a transition that changes them (O1 decides the size policy).
✓ audit write and field write commit together or not at all (existing guarantee).

R8: Export, API and partners handle the type.
✓ CSV and Excel exports include the totals and a readable summary of the rows (O2 fixes the format).
✓ the entity routes return and accept the shapes in §I; the third-party workflow-fields schema describes the columns.
✓ automation conditions and actions cannot read inside the table in v1; this is documented, not silently ignored.

R9: Tenant isolation holds on every surface.
✓ an isolation test attempts to read or write another tenant's rows through get, list, export, third-party routes and transitions; all return the usual 404 or empty result.
✓ rows are never returned for a soft-deleted record unless the caller asked for deleted records.

R10: Limits and cost are bounded, with numbers.
✓ listing 100 records that each hold 100 rows adds no more than 2 database queries to the list, returns no rows (only `rowCount` and `totals`), and the response grows by at most 200 bytes per line-items field per record.
✓ computing totals for those 100 records takes ≤ 50 ms of server time; a get of one 200-row record computes in ≤ 20 ms (measured on the CI runner, asserted at 5× headroom).
✓ one table change writes an event, outbox row and audit entry of ≤ 4 KB each, whatever the table size.
✓ an oversize payload (more than 200 rows, a cell over 500 characters, or a body over 256 KB) is refused with a typed error before anything is stored.

R11: Translation and formatting.
✓ every new UI string exists in all 11 locales (the completeness test enforces it); numbers and currency use the viewer's locale; column labels are the tenant's own text.

R12: First consumer, the kit-consignment case.
✓ the case has "Items used" (code, description, qty, lot, unit price, amount = qty × unit price) with totals (sum of qty, sum of amount, row count).
✓ the Items counted step requires at least one row; the Billed step prefills the billed amount from the total.
✓ the demo pack's case shows 11 pieces and ₹31,100 for the example in the owner briefing, computed, not typed.
✓ `demo:verify` replays raise, count, bill and checks the total.

R13: Concurrent edits never silently lose rows, and unrelated edits never cause a conflict.
✓ two users load the same case; the first saves a table change; the second's save returns 409 `STALE_WRITE` carrying the current `rev`, and the stored table is unchanged by the second request.
✓ while one user is editing the table, another moves the case to a new state or edits its severity; the first user's table save still succeeds (no false conflict).
✓ a write that sets a table without `expectedRevs` is refused with 422 `EXPECTED_REV_REQUIRED` and stores nothing.
✓ the admin UI turns the 409 into a plain "someone else changed this table, reload to see their changes" message and keeps the user's unsaved rows on screen.
✓ the check and the write are atomic (a test fires two writes at once; exactly one succeeds).
✓ a write that does not touch a line-items field is unaffected and needs no revision.
✓ a client cannot write `__rev` directly (reserved-key rule), and the revision increases by exactly one per accepted table write.

R14: Rows have stable identity.
✓ every stored row has a server-assigned `id`; editing a row keeps it; removing and re-adding creates a new one.
✓ audit and events refer to rows by `id` (R7), so "who changed row X from 8 to 6" is answerable.

R15: Payloads stay small everywhere a table could leak into.
✓ list, events, outbox, audit and exports follow the shapes in §I; a test asserts that none of them contains a row array.
✓ search finds a record by a value typed in a cell (a lot number); the row cap bounds what the search vector can grow by.

R16: Changing a column after data exists is safe.
✓ allowed: change a label, add an optional column, retire (hide) a column, change `compute`, `decimals` or `options`. Not allowed: change a key or a type, delete a column that holds data, make a new column required, add an `entity_ref`, `user_ref` or `file` column. Each refusal names the rule.
✓ values stored under a retired column stay in the record and come back in an export of raw data; they are not shown.
✓ a computed column is recomputed from the stored rows on the next read, so changing `compute` never rewrites data.
✓ a column change that makes a stored row invalid (a removed option, a lower decimals limit, a narrower range) does not lock the record: a row that comes back from the client exactly as stored is not checked again; every new row and every changed row is checked against the current rules (#1311).
✓ "while rows exist" counts soft-deleted records too, because a restore brings their rows back, and looks at the caller's tenant only: a platform field cannot be changed by a tenant at all (`SYSTEM_FIELD_IMMUTABLE`), so no other tenant's rows are affected.
✓ a field cannot be named like an engine key: the engine and the database both refuse a leading `__` (`__rev` holds the per-table revision), `constructor` and `prototype`; a column key cannot be `constructor` or `prototype`.

R17: One evaluator, identical on the server and in the browser.
✓ the admin UI and the engine call the same code; a shared conformance set (≥ 60 cases covering precedence, unary minus, decimals, rounding ties, division by zero, missing operands, limits) passes in both.
✓ a total shown while editing equals the total the server returns after saving, for every case in the set.
✓ an expression longer than 200 characters, nested deeper than 8 levels, or naming anything but a number column is rejected when the field is defined.

R18: Module seeds and upgrades.
✓ a module seed (SQL) can define a line-items field, including its columns and totals, and a fresh install works.
✓ an existing tenant's line-items field is never altered by a module upgrade (upgrades are insert-only); changing its columns later is a paired migration, and the upgrade guard's refusal says so.

R19: Privacy and security hold.
✓ an analytics-role query cannot read a line-items value (it has no grant on `fields`); a test proves it.
✓ the third-party workflow-fields route returns the field's type and columns; a create or update through the partner API is validated by the same rules (R2); an unknown column key is a 422.
✓ the expression grammar has no identifiers, functions or access beyond column keys, numbers, `+ − × ÷`, parentheses and `round`; a fuzz test of 10,000 random strings never throws outside the typed error and never runs longer than 10 ms.
✓ `/security-review` passes before Phase 1 ships.

## §V Invariants

- no JavaScript is evaluated anywhere in this feature; the grammar is closed and checked at definition time.
- computed values are never stored; the only stored amount is one a person confirmed.
- money arithmetic is exact: integer minor units, one rounding rule, documented.
- row order is preserved and is part of the value.
- a read never returns another tenant's rows.
- a field's type never changes after creation.
- every UI string exists in all 11 locales.
- a write that sets a table without the current table revision is never accepted; the revision lives in a reserved key no client can write.
- no list, event, outbox row, audit entry or export carries a whole table.
- row `id`s are server-assigned and never reused.
- a line-items value is never readable by the analytics role.
- the server and the browser compute the same totals from the same rows, by the same code.
- a column's key and type never change once the field exists.

## §T Tasks

| id  | task                                                                                                                                                    | phase | status                                                                                                                   | depends |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------ | ------- |
| T0  | **human:** ADR for the `line_items` field type (engine contract, closed expression grammar, storage in `fields`, limits, audit size policy)             | 0     | done (ADR-026 accepted)                                                                                                  | —       |
| T1  | expression parser and exact-decimal evaluator (pure, property-tested)                                                                                   | 1     | done (#1294)                                                                                                             | —       |
| T2  | register the type; definition validation in the engine and `create-field` route                                                                         | 1     | in progress (#1259): engine rules and gate built; routes and registration in slice 3                                     | T1      |
| T3  | value validation; row ids; empty table stored as absent; computed get shape and list summary shape                                                      | 1     | in progress (#1259): create, update, get, list wired in the engine (slice 2b); other read surfaces in slice 3            | T2      |
| T4  | audit and event diff with redaction, export, third-party schema and validation, search check                                                            | 1     | in progress (#1259): events, outbox and audit carry summaries (slice 2b); export, partner schema and search in slice 3   | T3      |
| T5  | isolation, analytics-role, payload-bound and cost tests (R10, R15, R19)                                                                                 | 1     | blocked (T0)                                                                                                             | T3      |
| T5a | concurrency: per-table revision in `fields.__rev`, row lock, `expectedRevs` precondition, typed 422/409, two-writers test, no-false-conflict test (R13) | 1     | built in the engine (slice 2b): row lock, expectedRevs, typed 422 and 409, two-writers test; admin UI message in phase 2 | T3      |
| T5b | column-change rules in the engine and field builder (R16) and module seed/upgrade guard message (R18)                                                   | 1     | in progress (#1259): engine column rules built, field builder next                                                       | T2      |
| T5c | expression and payload fuzz tests; `/security-review` (R19)                                                                                             | 1     | blocked (T0)                                                                                                             | T3,T4   |
| T6  | row editor component (desktop and phone)                                                                                                                | 2     | components built (not yet in a form)                                                                                     | T3      |
| T7  | read-only display on the record page; prefill hint                                                                                                      | 2     | read-only view built (not yet on the page); prefill hint built                                                           | T3      |
| T8  | field-builder UI for columns and totals                                                                                                                 | 2     | blocked (T0)                                                                                                             | T2      |
| T9  | create, edit and transition forms: editor, required rule, prefill, stale-write message that keeps unsaved rows                                          | 2     | blocked (T0)                                                                                                             | T6,T7   |
| T10 | all 11 locales for every new string                                                                                                                     | 2     | T6 and T7 strings done in 11 locales; T8 strings open                                                                    | T6,T8   |
| T11 | phone audit of the editor, display and transition form                                                                                                  | 2     | blocked (T0)                                                                                                             | T9      |
| T12 | kit-consignment module config and pack using the field (demo-packs T14–T17)                                                                             | 3     | blocked (T0)                                                                                                             | T9      |
| T13 | docs: module catalogue note, local-setup, week-log                                                                                                      | 3     | blocked (T0)                                                                                                             | T12     |

phase gate: all unit, integration, isolation tests, lint, typecheck pass before the next phase; `/security-review` before Phase 1 ships (new field type on every record surface).

### Open decisions (for the ADR)

| id  | question                                                                           | recommendation                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | How much of a table to write into an audit entry.                                  | Row count and totals always; full before/after rows only on a transition, capped at 200 rows.                                                                                                                                                                               |
| O2  | Export format.                                                                     | Totals as their own columns plus one text cell "code × qty @ price; …"; a second sheet of rows in Excel.                                                                                                                                                                    |
| O3  | Allow `entity_ref` columns later (e.g. pick the model item and default its price)? | Not in v1; revisit when a second consumer asks.                                                                                                                                                                                                                             |
| O4  | Currency stored as `{amount, currency}` elsewhere; per-column currency here?       | One currency per currency column, from the column config; no mixed-currency rows.                                                                                                                                                                                           |
| O5  | Show a table total as a column on the board or list.                               | Later; needs the list endpoint to compute per page.                                                                                                                                                                                                                         |
| O6  | More functions than `round`.                                                       | No; add when a real case needs one.                                                                                                                                                                                                                                         |
| O7  | Guard required or optional?                                                        | **Decided 2026-12-08: required**, and per-table revision (not record `updatedAt`, which would fail a table save whenever anyone moves the case to another state).                                                                                                           |
| O8  | Default sensitivity for a new line-items field.                                    | `internal`, so totals remain visible to automations and audit; an admin can set `financial` per field, which redacts the diff.                                                                                                                                              |
| O9  | Where the shared evaluator lives.                                                  | **Decided 2026-12-08: new zero-dependency package** (`packages/line-items`), with the dependency rule, ESLint boundaries, `pnpm dep:check` and the CLAUDE.md table updated in the same change.                                                                              |
| O10 | Later analytics over item lines (margin, capital tied up, best-selling items).     | Out of scope. `fields` is deliberately not exposed to analytics; a derived reporting projection is the future path and needs its own ADR. Stated so nobody assumes tables are reportable.                                                                                   |
| O11 | Does an audit diff keep the typed text of a line-item cell?                        | **Decided (owner, 2026-12-09): yes.** The diff keeps cell text (an item description, say). A table that holds personal text must be tagged `pii`, which replaces its diff with `"[REDACTED]"`; `rowCount` and `totals` stay. Documented for admins who define such a field. |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |

---

_spec is source of truth — update as decisions are made_
