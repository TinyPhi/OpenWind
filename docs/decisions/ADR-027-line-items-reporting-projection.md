# ADR-027: Reporting over line items — a derived projection, never the table itself

**Status:** Proposed
**Date:** 2026-12-08
**Deciders:** Engineering Lead and project owner (acceptance pending)
**Related to:** ADR-001 (two-layer tenancy; per-table analytics policy), ADR-019 (reporting tenant
isolation, Decisions 5 and 6), ADR-026 (line-items field), `docs/specs/gdpr-erasure-coverage.md`,
`docs/specs/retention-classes.md`, `docs/specs/superset-embedded-dashboarding.md`
**Supersedes:** —
**Superseded by:** —

---

## Context

### Problem

ADR-026 puts a table of rows inside a record's `fields`. ADR-001 and ADR-019 deliberately give the
analytics role **no grant on `fields`**, because a form payload may hold raw PII (migration 0122
withdrew it after the datasets were repointed to two trigger-maintained mirror columns). So a table
of item lines is, by design, invisible to reporting.

That is the right default and it must stay. But the product's own roadmap asks for exactly the
questions that need lines: the planned asks of the first consumer, a consignment pack: "rate and margin tracking", "capital tied up in
sets out" and "brand used on every case", and for any customer using the field for invoices or
purchase orders, "spend by item" and "most-used items". Without a decision, the likely outcome is a
one-off grant on `fields` or a hand-built Superset dataset over JSON, which would undo ADR-019
Decision 5.

### What exists, and what it forces (verified 2026-12-08)

| Fact                                                                                                                                                                                   | Where                                                                           | Consequence                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Payload columns are never granted to analytics; charts read trigger-maintained mirrors (`reporting_title`, `reporting_department`, `reporting_priority`) and a `security_invoker` view | ADR-019 Decision 5; migrations 0117, 0121, 0122, 0123, 0124                     | A projection is the established pattern. The question is how this one differs.                |
| "My work only" is a RESTRICTIVE row policy on `entity_instances` keyed on `assigned_to` / `created_by` and the session's `app.reporting_scope` / `app.reporting_user_id`               | ADR-019 Decision 6; migration 0116                                              | Item-line rows must inherit the visibility of their parent record.                            |
| Every migration that creates a table needs an `-- analytics: excluded(…)` or `included(…)` annotation                                                                                  | `scripts/check-analytics-annotations.ts`                                        | Declared up front.                                                                            |
| A new tenant table must be added to the tenant purge or explicitly exempted, and the purge test's fixture must populate it                                                             | `tenant-purge-full-coverage` and `erasure-table-coverage-guard` isolation tests | Lifecycle is enforced by CI, not memory.                                                      |
| Computed columns are never stored in the record (ADR-026 Decision 4) and the grammar is evaluated by shared TypeScript                                                                 | ADR-026                                                                         | A database trigger cannot compute them. This is where this projection differs from 0117/0121. |
| Superset Stage 2 (standalone, SQL Lab) is off pending review                                                                                                                           | CLAUDE.md, ADR-019                                                              | Anything readable by analytics must be safe against a user who writes their own SQL.          |

### Constraints

- Exclusion by construction, not redaction (ADR-019 Decision 5): what must not be read is never written
  to a place reporting can read.
- Tenant isolation in two layers (ADR-001) on every new table.
- The projection is derived and disposable: the record stays the single source of truth.
- Reporting must see **computed** values (a line's amount), which the record does not store.

---

## Decision

### Decision 1 — A derived, read-only projection table, `reporting_line_items`

One row per table row, written only by the platform, never by users or reporting. The record's JSON
remains the source of truth; reporting reads the projection and nothing else.

Columns: `id`, `tenant_id`, `instance_id`, `entity_type_id`, `field_name`, `row_id` (ADR-026 row
id), `position`, `measures` (jsonb), `dimensions` (jsonb), `projected_at`. Indexed on
`(tenant_id, entity_type_id, field_name)` and `(instance_id)`.

### Decision 2 — A field opts in, per column, and only safe column types are projectable

A line-items field has `reporting: { measures: [key…], dimensions: [key…] }`, empty by default.
Measures are number or currency columns, including computed ones. Dimensions are enum or date
columns, and grants SELECT on the view only (analytics access is default-deny, ADR-001). **Text columns can never be projected**, and a field tagged `pii` cannot opt in. Only an
admin can change this setting. `measures` and `dimensions` therefore contain only allow-listed,
non-free-text values by construction: nothing else is ever written, so nothing else can be read.
`financial` fields may opt in: reporting on money is the purpose, and analytics access is already
role-gated (open question 1).

### Decision 3 — The engine maintains the projection in the same transaction

A single function in the entity engine, called by create, update, delete, restore and archive paths,
replaces a table's projection rows (delete then insert, at most 200 rows) inside the transaction that
writes the record. It uses the ADR-026 shared evaluator, so computed values are included. A change
to the record and its projection commit or fail together; reports are never stale relative to the
record.

This **deliberately differs** from the trigger-maintained mirrors of 0117/0121, which copy a stored
value. A database trigger cannot evaluate the expression grammar, and computed values are not stored
in the record. The cost is that only the engine writes tables; module seeds do not write records, the
demo-pack tooling goes through the engine, and a guard test asserts that the engine's write paths
are the only ones that set a line-items field.

### Decision 4 — The projection can always be rebuilt, and drift is detected

A worker job rebuilds a tenant's (or one field's) projection from the records, idempotently and in
batches. It runs when a field's `reporting` setting changes and on demand. A nightly reconciliation
compares row counts and the set of row ids per field against the records and raises a telemetry
metric on any difference (ADR-015), so drift is noticed instead of discovered in a board meeting.

### Decision 5 — Access: a view, a grant on the view, tenant policy, and a parent-derived "my work only" policy

Reporting reads a `security_invoker` view `reporting_line_items_v` (as 0124 does for instances), holding
only the safe columns. The base table has the two-layer tenancy of ADR-001: an explicit `tenant_id`
filter in every engine query and an RLS policy. "My work only" is a RESTRICTIVE policy on the table
that allows a row when the session is tenant-wide, or when the **parent record** is the user's
(`EXISTS` over `entity_instances` on `instance_id`, with the same `assigned_to` / `created_by`
test as migration 0116). Deriving visibility from the parent, instead of copying owner columns into
every row, means reassigning a case can never leave stale owners in the projection.

**Fail closed (ADR-019).** The table carries the two policies every table `analytics_user` can read already carries: the RESTRICTIVE `reporting_tenant_binding`, which requires a tenant verified through `reporting_bound_tenant()` (migration 0128, an HMAC over tenant, scope and user id), and `reporting_own_rows`. A session whose binding is missing or does not verify sees no rows. When the scope setting is absent, the verified tenant sees all of its own rows, which is the staff and embedded behaviour of ADR-019 Decision 6. The session settings alone can be changed by anyone who can run SQL, so a client other than Superset must receive the same stamping and signature, or it must not be given access. The migration proves this with isolation tests that try to change the settings.

### Decision 6 — Lifecycle is wired in before the table exists

Tenant purge: the table is added to the purge list and to the test fixture. Soft-delete: the
projection rows are removed with the record and restored with it. Retention: rows follow their parent
(hard delete of a record deletes its rows). Erasure: no change, because no free text and no user
reference is ever projected. The migration carries `-- analytics: included(…)` with the exact
columns.

### Decision 7 — Consumers: embedded Superset first, no SQL clients, in-app reports later

This ADR provides the table, the view, the grants and the rebuild, and defines no dashboards.

- **First consumer:** fixed, provisioned dashboards embedded in admin-ui (ADR-019 Stage 1), with datasets over `reporting_line_items_v`. This works while Stage 2 is off.
- **Not offered:** any client that gives users SQL, including SQL Lab, until ADR-019's Stage 2 gate is met.
- **In-app reports** through the entity engine would read the projection with the application role, with an explicit `tenant_id` filter and visibility derived from the parent record in code. They are possible but not decided here; they need their own decision when first wanted.

### Decision 8 — Built when needed, not before

Implementation waits for the first request for an embedded report over item lines (Decision 7), and for ADR-026's prerequisites (row ids,
the shared evaluator, the table revision). Nothing in ADR-026's first phases changes: its row ids and
summary shapes are what make this additive.

---

## Alternatives considered

**A1. Grant analytics the record's `fields`.** Rejected: reverses ADR-019 Decision 5 and migration
0122, and exposes every free-text cell and any PII in a record to SQL Lab users.

**A2. Trigger-maintained projection, like 0121.** Rejected: cannot compute derived columns; would
require storing computed values in the record, which ADR-026 forbids.

**A3. Make rows real database rows from the start (ADR-026 A1).** Not chosen now, for the
reasons ADR-026 gives. This ADR is the alternative's cheaper cousin: the same reporting capability
without moving the source of truth. **Revisit** if tables routinely exceed a few hundred rows or the
projection's write cost proves material.

**A4. Asynchronous projection through the outbox.** Cheaper on the write path, but reports lag the
record and a failed projection is silent. Kept as a documented escape if Decision 3's synchronous
cost proves too high at the 200-row cap.

**A5. Export to an external warehouse.** Out of scope: a different product decision with its own
isolation and erasure story.

**A6. Redact `fields` in a view.** Rejected for the reason ADR-019 already records: a redacting view
has to read what it hides.

---

## Consequences

### Positive

- Margin, capital-tied-up and item-mix reports become possible without weakening the privacy line.
- Isolation, "my work only", purge and annotation rules are the existing ones applied once, not
  re-invented per report.
- The record stays the single source of truth; the projection is disposable and rebuildable.

### Costs

- One more tenant-scoped table, a view, a worker job and a nightly check to maintain.
- Write amplification on every table write: one delete and up to 200 inserts in the same transaction
  (target: ≤ 20 ms added at 200 rows; measured before this is accepted as built).
- Only number, currency, enum and date columns are reportable; a question about a text column needs a
  new typed column, by design.

### Risks and mitigations

| Risk                                        | Mitigation                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Projection drifts from the record           | Same-transaction write, a single engine choke point, rebuild job, nightly reconciliation metric                     |
| A path writes a table without the engine    | Guard test over write paths; seeds do not write records                                                             |
| Reporting user reads another person's lines | Parent-derived RESTRICTIVE policy; isolation tests for cross-tenant and own-rows, including SQL written by the user |
| PII reaches the projection                  | Text never projectable; `pii` fields cannot opt in; allow-list by construction                                      |
| Rebuild is slow on a large tenant           | Batched, resumable, per-field; runs off the request path                                                            |

---

## Out of scope (this ADR)

Superset datasets and dashboards; SQL Lab and any client that gives users SQL (ADR-019's Stage 2 gate); in-app reports over the projection; projecting text columns; a warehouse; reporting
over formulas or rollups; cross-field computed measures beyond what a column's own `compute` gives;
retrofitting existing modules.

---

## Open questions for the human reviewer

| #   | Question                                                                           | Recommendation                                                                                           |
| --- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | May `financial` fields opt into the projection?                                    | Yes: reporting on money is the point, and analytics access is role-gated. `pii` stays excluded.          |
| 2   | Synchronous (same transaction) or asynchronous projection?                         | Synchronous at the 200-row cap; keep A4 as the documented escape.                                        |
| 3   | `measures` / `dimensions` as jsonb, or typed slot columns?                         | jsonb for v1 (flexible, allow-listed by construction); typed slots only if query performance demands it. |
| 4   | Who may change a field's `reporting` setting?                                      | Admin only, audited.                                                                                     |
| 5   | Build now with ADR-026, or wait for the first report?                              | Wait. Decision 8 keeps ADR-026 unchanged either way.                                                     |
| 6   | Does the nightly reconciliation belong in the existing retention/telemetry worker? | Yes; a metric and an alert rule, per ADR-015.                                                            |
