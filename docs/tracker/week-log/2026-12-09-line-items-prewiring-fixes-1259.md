# 2026-12-09 — Line-items, slice 2a: what Vijit made conditions of wiring (#1259)

His review of slice 1 (#1306) approved it and listed what must be settled before the rules are wired into the engine. Still nothing is reachable: `line_items` is not in `FIELD_TYPES` and no route or engine path calls the module.

## G1, `__rev` and field names

The review said the create-field route's pattern allows `__rev`. It does, but `addEntityField` already refuses a leading `__`, `constructor` and `prototype` (`isReservedFieldName`), so an admin could not create one; the real gap is module seed SQL and any direct insert, which skip the engine. A test now shows the engine refusing all five names and storing nothing. **Migration 0177** adds `CHECK (name !~ '^__' AND name NOT IN ('prototype', 'constructor'))` on `entity_fields`, tested with direct inserts, with ordinary names, a single leading underscore and an embedded `__` still accepted. With the constraint dropped the test fails.

## G2, narrowing changes

Chose the second of his two options: only new and changed rows are checked against the current rules. A row that comes back exactly as stored (same cells in any order, empty cells ignored, retired columns left out) was valid when written and is not checked again, so removing the option `Loaner` does not stop anyone saving other rows of a record that has a `Loaner` row. Editing that row, or adding one with `Loaner`, is refused. Table-wide limits still apply. Spec R16 says so. With the filter off, three of the new tests fail.

## G3, bytes

The audit cap now measures UTF-8 bytes with `TextEncoder`. A table of Devanagari text that is about 2,600 characters and about 5,000 bytes falls back to counts. With characters counted, the test fails.

## S1, `constructor`

`constructor` and `prototype` are reserved column keys, and cells are read from the row's own properties, so a saved config that still has such a column cannot read `Object.prototype.constructor` for an empty cell. **The bug was real:** the inherited value satisfied a required column; the test fails with the old read.

## S3, "while rows exist"

`lineItemsFieldHasData` counts soft-deleted records and looks at the caller's tenant only (a tenant cannot change a platform field at all). Real-database tests: no records, no value, a null (how an empty table is stored), rows, a soft-deleted record, another field, type and tenant, and a field name that is not SQL.

## For the wiring slice

- **S2:** strip `__rev` from every read (get, list, export, partner API, search) and refuse it in write payloads, with a test for each.
- **S4, privacy of the audit diff.** `lineItemsChange` stores old and new cell values like every existing field audit. Per-user erasure clears actor ids on audit rows (`admin_audit_log.actor_id`, `acting_person_id`) but not free text inside before and after snapshots, so a name typed into a cell stays in the audit entry until the tenant's audit retention or purge removes it. That is the same for every field today; the tenant purge covers it. Worth an owner decision before partners type personal data into cells, not a change in this slice.

## Checked

- line-items: 130 tests; entity-engine: 45 in the rules file; 9 real-database tests; db journal test; typecheck and lint clean.
