# ADR-028: Workflow and Entity-Type Definitions — Edited in Place With a Change Record, Not Versioned

**Status:** Accepted (owner, 2026-12-08, as written: [owner decision on #1264](https://github.com/TinyPhi/OpenWind/issues/1264#issuecomment-7518945712))
**Date:** 2026-12-08
**Deciders:** Engineering Lead and project owner
**Tracking issue:** #778
**Related to:** ADR-001 (MT-04), ADR-002 (WE-01, Amendment 1), ADR-003 (EV-01, EV-02), ADR-004 (CF-03, CF-04), ADR-006, ADR-026 (column changes after data exists)
**Supersedes:** —
**Superseded by:** —

---

## Context

### Problem

Three accepted ADRs ask the same question under different names and leave it open: should an entity type or a workflow have versions (ADR-001 MT-04, ADR-002 WE-01, ADR-004 CF-03 for platform-wide definitions)? Nothing in the schema or the engine answers it, and several shipped features quietly assume an answer. It needs to be decided once, so that module upgrades, partner APIs, state overrides and line-item columns all lean on the same rule.

### What exists today (verified 2026-12-08)

| Fact                                                                                                                                                                                                                                                                                       | Where                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `entity_types` and `workflows` have no version column. A definition is one row, edited in place.                                                                                                                                                                                           | `packages/db/src/schema/entity-engine.ts`, `workflow-engine.ts` |
| An instance stores its position as the state's **name** (`entity_instances.current_state`). Events store `from_state` and `to_state` as names.                                                                                                                                             | schema, ADR-002                                                 |
| Renaming a state cascades to transitions, the workflow's initial state and `entity_instances`. Events are append-only (migration 0147) and keep the old name.                                                                                                                              | `packages/workflow-engine/src/workflow-crud.ts`                 |
| Deleting a state that instances or transitions use is refused (`WORKFLOW_STATE_IN_USE`).                                                                                                                                                                                                   | `workflow-crud.ts`, `errors.ts`                                 |
| Editing a workflow's transitions or conditions applies at once to in-flight instances.                                                                                                                                                                                                     | engine reads definitions at transition time                     |
| Admin audit entries exist for workflow admins, transition roles, transition conditions and the override policy. No audit action exists for adding, renaming or removing a state or transition, SLA hours, or an entity field.                                                              | `packages/audit` action list                                    |
| Module upgrades are additive and insert-only; the tenant's row wins (ADR-004 CF-04). ADR-004 CF-03 decided a per-tenant record of the applied module version; as of 2026-12-08 no such table exists in `packages/db/migrations` and only a locked-transaction primitive (#858) has merged. | ADR-004, migrations                                             |
| Field type changes are not possible today (no code path writes `fieldType`); deleting a field has no reference check.                                                                                                                                                                      | ADR-003 EV-01, EV-02                                            |

### Constraints

- Config-first (ADR-004): customers change processes by changing data, so definitions change often.
- Event history is append-only and must stay readable after a definition changes.
- No customer has yet needed an in-flight case to finish under the rules it started with.

---

## Decision

### Decision 1 — Definitions are not versioned in v1; changes apply immediately

Entity types, fields, workflows, states and transitions stay single-row, edited in place. An in-flight instance is always governed by the definition as it is now. Adding a version column, pinning instances to a version or running two versions of a workflow side by side is **not** built.

### Decision 2 — The guard rails that make in-place edits safe are required, not optional

1. A state or transition that is in use cannot be removed (exists for states; extended to the reference checks below). Tracked by #1247 (field deletion) and #1248 (audit entries).
2. A rename cascades to everything that stores the name, except append-only events, which keep the name they were written with. The History view shows the recorded name.
3. **Deleting an entity field is refused while an automation rule, a formula or a transition condition references it** (ADR-003 EV-02), with the references listed in the error.
4. A field's type does not change after creation. A different type means a new field and a data move (ADR-003 EV-01).
5. Line-item columns follow ADR-026 Decision 9, which already restricts changes after data exists.
6. Module upgrades stay additive and tenant-wins (ADR-004 CF-04). An upgrade never edits a tenant-modified row.

### Decision 3 — Every definition change leaves an audit entry

The admin audit log gains actions for state added, renamed and removed, transition added and removed, SLA hours changed, and entity field added, changed and removed, each with the actor, the object and the old and new values (no record data). Together with the existing actions this lets an auditor reconstruct which rules were in force on a given date, which is the usual reason someone asks for versions.

### Decision 4 — The decision is revisited on a named trigger

Versioning is reopened when any of these happens, and not before:

- a customer needs in-flight cases to finish under the rules they started with (typically a regulated approval);
- an auditor or contract requires the rule in force at a past date and the audit trail of Decision 3 cannot supply it;
- a module upgrade must modify, not only add to, a definition a tenant already has.

When reopened, the starting point is a copy-on-write definition snapshot referenced by `instance.definition_version`, so that instances can be pinned without changing how names work.

---

## Alternatives considered

**A1. Version workflows and pin instances to the version they started on.** Right for regulated approvals, but it touches the engine, the transition API, SLA scheduling, the partner API, the admin UI and every module upgrade, and it makes the History view show states that no longer exist. No customer needs it today.

**A2. Version entity types only (fields).** Rejected: the cost is mostly in how values are read back, and ADR-026 already protects the one place where column drift is dangerous.

**A3. Snapshot a copy of the definition on every edit (history only, no pinning).** Cheaper than A1 and answers the auditor's question. Not chosen alone: Decision 3's targeted audit entries are smaller and cover the same need without storing whole definitions. It is the first step if Decision 4 triggers.

---

## Consequences

### Positive

- One answer to three open questions. Module upgrade, override and line-items designs no longer assume different things.
- Small and mostly additive: three guard rails to extend and a set of audit actions to add.

### Costs

- An admin who edits a workflow changes the rules for cases already in flight. This is accepted and, with Decision 3, auditable.
- A rename leaves old names in event history. The History view must not assume `to_state` still exists as a current state.

### Risks

| Risk                                          | Mitigation                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| A customer later needs pinning                | Decision 4 names the triggers and the starting design                     |
| Audit entries carry values that are sensitive | Definition values only, never record data; same redaction rule as ADR-002 |

---

## Out of scope

Pinning instances to a definition; side-by-side workflows; rollback of a definition edit; versioning automation rules (they are already enabled or disabled, with execution history).

---

## Open questions for the human reviewer

Accepted as written on 2026-12-08: the recommendations below stand as decided. The guard rails are tracked in #1247 (refuse deleting a referenced field) and #1248 (audit definition edits); the module-version table in #1253, which stays deferred until a seed change must reach installed tenants.

| #   | Question                                                                                                                                                      | Recommendation                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 1   | Accept "no versioning in v1" with the guard rails and audit above?                                                                                            | Yes.                                                    |
| 2   | Is CF-03's per-tenant module-version table still wanted? It decides module upgrades, not definition versions, and has not been built although #673 is closed. | Keep it, track it in #1253, and confirm #673's closure. |
| 3   | Retention class for the new audit actions.                                                                                                                    | The same as other admin audit entries (ADR-015).        |
