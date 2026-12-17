# 2026-12-09 — Line-items, slice 2b: the engine create, update, get and list paths (#1259)

The rules of slice 1 and the conditions of slice 2a are in. This slice wires them into the engine. **Nothing is reachable yet:** `LINE_ITEMS_FIELD_ENABLED` is false, `addEntityField` refuses a `line_items` field (`NOT_AVAILABLE`), and a guard test blocks switching it on while any place that reads a record's fields is unreviewed.

## What is wired

- **Create:** each table in the payload is validated, given server row ids, stored as null if empty, and starts at revision 1. A required table needs at least one row. The record comes back with the get shape.
- **Update:** a payload that could be a table write (a list or null value) causes the record to be read again under `FOR UPDATE`; the revision check and the write then cannot interleave with another writer's. A table named in the payload needs `expectedRevs[<field>]`: missing is `EXPECTED_REV_REQUIRED` (422), stale is `STALE_WRITE` (409) with the current revision; both store nothing. An edit to any other field needs no revision and cannot conflict; the table and its revision are left alone. A write that sets no table takes no lock (ordinary updates are unchanged).
- **Get and list:** a get returns `{ rev, rows with computed cells, rowCount, totals }`; a list only `{ rev, rowCount, totals }`. A table never written reads as empty at revision 0 so a client can send that revision with its first write. The `__rev` key is in no read.
- **Events, outbox and audit:** a table is replaced by `{ rev, rowCount, totals }` in the create event, the outbox payload and the audit snapshots; an update's `changed` map and the after-snapshot also carry the row-level `diff` (ids and the changed cells only). A table tagged `pii` or `financial` keeps count and totals and shows `diff: "[REDACTED]"`. The recorded shape is `old: { rev, rowCount, totals }` and `new: { rev, rowCount, totals, diff }`, equivalent in content to the ADR's `{ rowCount: {old,new}, totals: {old,new}, diff }`.
- **Bulk create and bulk update** refuse a record that names a table (`NOT_SUPPORTED_IN_BULK`, per record, the others proceed), and bulk create refuses a type whose table is required, since it cannot supply it.
- **API:** `PATCH /entities/:id` takes `expectedRevs`; the two errors are mapped.

## The guard

About 25 places outside the engine select `entity_instances.fields` themselves (routes, dashboards, partner API, workers, other packages). Each could return a whole table, or `__rev`, as stored. `line-items-read-sites.architecture.test.ts` lists every one (37 files), marks three as audited (usage count, retention delete, user erasure) and the rest `todo`, fails when a new reader appears unclassified, when a listed file no longer reads the column, and when the type is switched on with any `todo` left. **Slice 3 clears the list before it flips the switch.**

## Checked

- 21 real-database tests: the owner's example computed (11 pieces, 31,100); revision rules (missing, stale, current, +1 per write, row ids kept, unknown id refused); no false conflict; two simultaneous writes at one revision give exactly one winner (6 of 6 runs); required tables; null and empty; summaries in the audit entry and the outbox; list shape; bulk refusals; the gate. Unit tests for the two error codes. 359 existing entity-engine tests and 23 api tests unchanged and passing; typecheck and lint clean.
- Can it fail: without the row lock the two-writers test failed in 2 of 3 runs; with the event summary removed the outbox test fails; with the list shape changed the list test fails; a new unclassified reader and the switch turned on early each fail the guard. Files restored byte-identical.

## For slice 3

The 34 `todo` sites; the field-builder and create-field route definition checks (`parseLineItemsConfig`, `assertColumnChange` with `lineItemsFieldHasData`); partner `workflow-fields` schema and writes through the same rules; CSV and Excel export; search; the isolation and analytics-role and payload-bound tests; transitions that set fields (workflow engine); registering the type; then flipping `LINE_ITEMS_FIELD_ENABLED`.

## Security review of the write path (2026-12-09)

`security-reviewer` read the diff. Nothing was exploitable (the type cannot be created yet), but it found nine gaps in paths the first version did not touch, all fixed in this slice with a test each:

1. **A lost update that defeated the revision check (medium-high).** The lock was taken only for a write that names a table, so an edit of another field read the record before a table write committed and then wrote the whole column back from that stale read, undoing the rows and rolling the revision back (revision 5 reused with other content). Now every write of `fields` locks the row first (one clause on the existing read, no extra query), and bulk update locks all its rows in one statement in id order, so overlapping bulk updates cannot deadlock. A test runs a title edit against a table write 8 times and requires both effects to survive; with the old lock rule it fails.
2. **Child create stored its fields with no validation (medium).** `createChildRelation` inserts the child directly, so a table would have gone in raw, with no row checks, ids, revision or size bound, and its rows into the created event. A payload that names a table is now refused there.
3. **Audit snapshots and the bulk-update response still carried rows and `__rev` (medium).** Delete, bulk update (both branches) and the bulk response now use the summaries and the shaped record.
4. **A no-op `PATCH {}` returned the stored rows and `__rev`.** Now shaped.
5. **Shaping was skipped when `__rev` was absent.** The single-record paths now always shape; the bulk paths shape when a revision exists, to avoid a query per record.
6. **A lookup field copied a target's table or `__rev` into another record.** A lookup never copies an engine key or a table (a table is recognised by its revision entry).
7. **The `?fields=` filter could probe table cells.** A filter key that starts with `__` or names a table is refused (`NOT_FILTERABLE`). The same probe already worked on every sensitive field before this change.
8. **A bad stored definition failed every create of the type.** A table's definition is parsed only when that table is written.
9. **Editing a definition skipped the checks.** `updateEntityField` now parses the new definition and applies the column-change rules with the has-data check.

Smaller: a corrupted stored entry (a `null` row) no longer makes a read or an audit diff throw; the guard now lists writers of `entity_instances` too (twelve files, each with the reason it cannot damage a table); a stale comment path is corrected.

**Limits the reviewer recorded, not changed:** cell values reach events and the outbox for a non-sensitive table, capped at 3,500 bytes, and sensitivity is per table, not per column; `STALE_WRITE` shows the current revision to a caller who may write but not read the table; the revision is optimistic concurrency, not an access control.

## Checked after the fixes

- 28 real-database tests (three runs), the whole API isolation suite (164 files, 1,342 tests), 361 entity-engine unit tests, 558 api unit tests around entities; typecheck and lint clean for entity-engine, api, worker, workflow-engine and automation-engine. The worker suite was not run locally in this session: CI runs it.
- Can it fail: with the lock back to "only a table write" the new lost-update test fails and the two-writers test fails in 2 of 3 runs; with the list filter open, and with the no-op PATCH unshaped, each fails its test. Files restored byte-identical.
