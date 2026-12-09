# 2026-12-08 — Edits to a definition are audited (#1248)

ADR-028 Decision 3, accepted by the owner on 2026-12-08: definitions are edited in place and not versioned, so the audit log is how an auditor reconstructs which rules were in force on a given date. Before, only workflow admins, transition roles and conditions, and the override policy were audited.

## Done

- **Nine audit actions:** `workflow.state_added`, `state_updated`, `state_removed`, `sla_hours_updated`, `transition_added`, `transition_removed`, and `entity_field.added`, `updated`, `removed`. Migration 0174 extends the `admin_audit_log` action check, re-listing all 72 earlier values; `AuditAction`, the outcome and request-kind maps and their tests carry the new values.
- **`apps/api/src/lib/audit-definition-edits.ts`:** one entry per kind per request, none when nothing changed, called in the same transaction as the write so a refused or rolled-back edit leaves no entry. Entries carry the actor, the object and the old and new definition values (names, labels, SLA hours, field configuration), never record data. A state change that touches the SLA also writes `sla_hours_updated`, so an SLA's history can be read on its own.
- **Wired into:** the state create, update and delete routes; the transition create and delete routes; the canvas save (states added, removed and changed, transitions added and removed, diffed against the stored workflow); and the entity field create, update and delete routes.

## Tests

- 12 real-database tests through the real handlers: each edit kind, rename flagged, label and SLA as separate entries, a no-op edit writes nothing, a refused edit writes nothing, a canvas save including a no-op save, no record value appears in any entry, and another tenant can neither edit nor see the entries.
- The existing guard test that inserts every `AuditAction` into the real constraint covers migration 0174 with no change.
- Route unit tests updated for the new calls and extended: state, transition, canvas and field audit assertions.
- With the no-op guard removed, the field test fails; with the audit call dropped from the state update route, 4 tests fail. Both files were restored byte-identical.

## Left alone

- **Not audited, by the ADR's list:** a transition's label or required fields changing, workflow-level fields (name, initial state), and edits made by module seed SQL (no actor).
- **Migration number:** this is 0174, as is the API key expiry PR (#1286). Whichever merges second renumbers; the journal test (consecutive idx, rising `when`) catches a mistake.
