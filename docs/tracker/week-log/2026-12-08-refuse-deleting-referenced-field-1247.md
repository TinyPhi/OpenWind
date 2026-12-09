# 2026-12-08 — A field that something uses cannot be deleted (#1247)

ADR-028 Decision 2 item 3 (ADR-003 EV-02), accepted by the owner on 2026-12-08: deleting an entity field is refused while an automation rule, a transition or a formula names it, and the refusal lists them.

## Done

- **`findFieldReferences` (`packages/entity-engine/src/field-references.ts`):** reads, for the tenant, the automation rules (conditions, and the actions `set_field`, `webhook` field list, `create_entity`, `create_child` incl. the parent's write-back field and description template), the transitions of workflows of this entity type (conditions and required fields) and the type's other formula fields (`fields.name`, `fields["name"]` or a bare name).
- **`deleteEntityField`** throws `FIELD_IN_USE` with the references before it deletes anything. A field nothing uses deletes as before.
- **API:** `409 FIELD_IN_USE`. The message names up to five references and counts the rest, because the admin UI shows only the message; the full `references` list is in the body too.
- **Scoping, on purpose over-cautious:** a rule is skipped only when its trigger names a different entity type (by id, by name, or through a workflow of another type). An unscoped rule counts for every type. A false refusal is fixed by editing the rule; a missed reference is a silent breakage.
- **Why in `entity-engine`:** ADR-003 EV-02 recommended it, and every caller then gets the guard. The package may import only `db`, so the JSON shapes are read as plain data, with a header comment pointing at the types they mirror.

## Tests

- 12 unit tests of the pure matchers; two for the delete function (refusal deletes nothing; passes the right arguments); two for the HTTP mapping.
- 12 real-database tests: one per reference kind (condition, action, create_child, transition condition, required field, formula), every kind listed together, an unreferenced field, a rule scoped to another type, a workflow of another type using the same name, another tenant's rule, and a field that deletes once its rule is gone.
- With the guard disabled, 8 of the real-database tests and the unit test fail; with the scoping check disabled, the scoped-away test fails. Both files were restored byte-identical. entity-engine (304) and api (1587) unit suites pass.

## Left alone

- **Race:** a rule created between the scan and the delete is not caught; the check and the delete share one transaction but no lock. Rare, and the same state the system was in before this change.
- **Not scanned:** `notify` payloads, connector actions, saved views and filters, reports, and the retired `field.changed` trigger. The scan is the three kinds the ADR names.
- **The admin UI** still shows the failure as an alert with the message; no UI change was needed.
- #1248 (audit entries for definition edits) is separate.
