# Inspection Review — a small review pack for checks captured elsewhere

> A generic, config-first module that runs the review of an inspection: a due date, an overdue and escalation path, and a supervisor who approves or returns it, with the outcome going back as an event. The check itself (checklist, photos, offline work) is captured in a capture product (FieldFlow, AssetFlow, or any tool the customer already uses) and reaches OpenWind through the [integration contract](integration-contract.md). Vertical content (railway, telecom, plant) is data, never module code.

status: review
created: 2026-12-22
updated: 2026-12-25

---

Reshaped on 2026-12-24 after the line decision (option B, recorded on #1465): OpenWind runs the process and holds the work item; the thing and its evidence stay in a domain product. The first version of this spec was a full capture module and needed 19 engine gaps. This one keeps the review and drops the capture. Section M says where each earlier item went; the earlier text is in git history (#1442).

## §G Goal

- A tenant installs one `inspection` module and gets a review process for checks: each is a work item with a due date, overdue and escalation, a supervisor's decision, and an audit entry.
- A capture product creates the work item with a source block and a short summary of the result. The worker does the check in that product. The product moves the item to started and submitted and keeps the summary current. A person decides.
- The decision goes back to the product as an event, so the product can close its own record.
- With no capture product, a supervisor or admin creates the item and people move it. Nothing in the contract is needed for that case.
- Two unrelated verticals (a railway equipment pack and a telecom maintenance pack) install on the same module version using only seed data and pack data. This is the proof that the module is generic.
- Done is measurable: zero domain TypeScript added under `modules/` (ADR-004); the same item can be reviewed in admin-ui at 390px.

## §C Constraints

| constraint        | value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the line          | OpenWind holds the work item (owner, due date, state, decision, a reference to the source). It never holds the domain record, a domain calculation or a capture channel. The owner's decision of 2026-12-24 is on #1465; the ADR that records it is the owner's and is not written yet.                                                                                                                                                                                                                                                                                                                     |
| stack             | `modules/inspection/` = seed SQL + one-line stub `index.ts` (ADR-004), by analogy with `modules/vendor-approval`. Uses the workflow engine, the automation engine, on-call routing (3E), audit and the org directory. A new module also needs an entry in the module catalog (`packages/db/src/module-catalog.ts`, TypeScript, with its test) and an ADR-005 class: optional, minimum plan standard.                                                                                                                                                                                                        |
| engine gate       | the module's own design needs no new engine feature. It depends on the integration contract (its build tasks are in that spec's §T) for creation, updates and events, and on [transition-outcomes](transition-outcomes.md) (approved) for a deciding transition. Until that lands, approve and return are ordinary role-guarded transitions.                                                                                                                                                                                                                                                                |
| capture           | not in OpenWind: the checklist, photos, offline work, device and location capture, retries and the mobile client belong to the capture product. OpenWind accepts a bounded summary and may accept a few attachments (Q-1).                                                                                                                                                                                                                                                                                                                                                                                  |
| vertical content  | railway and telecom checklists, subjects, schedules and wording are private data, never in `modules/inspection/`. It reaches a real tenant as a solution pack (#1474, ADR-022 Amendment 2); the content stays in a private repository.                                                                                                                                                                                                                                                                                                                                                                      |
| auth              | existing `requireAuth` and roles `admin`, `agent`, `user`. The capture product holds a service key (#1473) and makes only service-permitted transitions, never a decision (contract R17). A person decides. Tenancy and RLS unchanged; cross-tenant access returns 404.                                                                                                                                                                                                                                                                                                                                     |
| limits            | the contract's: a summary of at most 16 KB, each value at most 4000 characters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| dependency rule   | the module imports no other module. A follow-up in another module goes through the event bus or an automation rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| out of scope (v1) | checklist and photo capture; offline sync; a native client; an asset registry and hierarchy (the product owns it); subject lookup and loading; group-schedule fan-out; a locked column and every-row condition; file metadata; evidence retention and forensic handling (all in section M); maintenance planning beyond recurrence; reports of MTBF or MTTR; SMS and voice alerts; a one-per-cycle guard for items made by a schedule rule or by hand (the contract's one open item per source record covers items a product creates); multi-step certification chains (a pack can model its own workflow). |

## §I Interfaces

### Entity type `inspection` (seed SQL, module-owned)

| field                       | type                  | notes                                                                                                                                           |
| --------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| title                       | text, system          | for example "{subject} — fortnightly"                                                                                                           |
| due date, remark, severity  | engine columns        | the four mandatory fields apply ([mandatory-ticket-fields](mandatory-ticket-fields.md))                                                         |
| subject_title, subject_code | text, copied          | what was checked, as the product names it; `subject_code` is indexed so a person can find the item from a code; `subject_title` is tagged `pii` |
| template_key, period_key    | text, copied, indexed | which check and which cycle, for example "stm-fortnightly" and "2026-W52"                                                                       |
| overall_result              | select, copied        | pass, pass_with_remarks, fail                                                                                                                   |
| failed_items                | number, copied        | how many checklist rows failed; the rows stay in the product                                                                                    |
| findings                    | longtext, copied, pii | a short text, at most 4000 characters                                                                                                           |
| source block                | contract              | `externalRef`, `sourceUrl` (the deep link to the full checklist and photos in the product), `sourceVersion`, `sourceRevision`; returned on read |

The "copied" fields are the workflow's declared copied-fields list (contract R3): only a source update writes them, and a user or an automation cannot. An item made by hand has no source block and leaves them empty.

`findings` and `subject_title` are tagged `pii` (owner decision 2026-12-25, Q-4): the integration contract redacts a `pii` field in every third-party read and outbound event, so the product does not get its own finding text back from an event. A pack that knows its text is clean may clear the tag.

### Workflow `inspection_flow`

States: `scheduled` (initial), `in_progress`, `submitted`, `approved` (terminal) and `cancelled` (terminal). Transitions: start (`scheduled` → `in_progress`), submit (`in_progress` → `submitted`), approve (`submitted` → `approved`), return (`submitted` → `in_progress`, comment required) and cancel (from any open state).

| transition      | who                                                                                     |
| --------------- | --------------------------------------------------------------------------------------- |
| start, submit   | a service, flagged service-permitted (contract R17), or a person with a role            |
| approve, return | a person, never a service; both are deciding transitions once transition-outcomes lands |
| cancel          | an admin                                                                                |

The approver is never the submitter ([segregation-of-duties](segregation-of-duties.md)). When a service submits, the actor is the service, and a `performedBy` person it reports never counts as the actor for the guard (contract R12), so the rule holds for a person-submitted item and is trivially met for a service-submitted one. The due date drives the existing overdue and SLA behaviour. The product submits only a finished check; OpenWind does not re-validate a checklist it never holds.

### What the contract gives this module (not restated here)

Create with a source block (R1), at most one open work item per source record (R2), a declared copied-fields list (R3), status and notes back (R4), ordered source updates (R5), a decision that keeps what it was made on (R6), a flag when a copied field changes after a decision (R7), outbound events with a per-item sequence (R9), and a refusal with `SOURCE_CHANGED` when the source changes while an approver is deciding (the contract's Q-2, accepted).

## §R Requirements

R1: The module installs from seed only and is idempotent.
✓ installing on a clean tenant creates the entity type, the workflow, the automation rules and the view configs; installing again changes nothing.
✓ `modules/inspection/` contains seed SQL, a README and the one-line stub only; the config-first test passes.
✓ the module has a catalog entry and an installable slug; the catalog test is updated; the module is optional with minimum plan standard (ADR-005).
✓ a module upgrade follows [module-upgrade-workflow](module-upgrade-workflow.md) (additive only).

R2: An inspection carries the four mandatory fields and a bounded summary.
✓ create without title, due date, remark or severity is refused.
✓ a summary key that is not on the declared list, or a summary over the contract's limits, is refused with a typed error naming it (contract R3).
✓ a list response carries the copied fields and the source link, never a checklist.

R3: The workflow enforces who does what.
✓ a service makes only the transitions flagged service-permitted; an approve or a return by a service returns 403 `TRANSITION_FORBIDDEN` and records nothing (contract R17).
✓ the approver is not the submitter; a return needs a comment and lands in `in_progress`.
✓ a transition request replayed after a lost response creates no second event, approval or notification.

R4: A decision keeps what it was made on.
✓ approve and return record the item's `sourceVersion`, `sourceRevision` and a snapshot of its summary, and a later source update does not change that snapshot (contract R6).
✓ a copied field that changes after the decision is flagged on the item (contract R7).
✓ approving records, through `evidence-on-close`, the SHA-256 of each file the reviewer accepted, who accepted it and when, as immutable evidence with erasure tombstones; this waits for that spec to be built (Q-1).

R5: The outcome goes back.
✓ approving or returning sends `work_item.transitioned` with `decidedOnVersion` to the product, in sequence order (contract R9).
✓ a tool that cannot subscribe receives the status and a note by write-back, and a failed write-back never undoes the decision (contract R4).

R6: Review, overdue and follow-up.
✓ a supervisor sees, and can approve or return, the submitted inspections assigned to a team they belong to, with the summary and the link to the product. Known limit: ADR-006's transition guards ignore `__accessUsers`, so a supervisor who holds only an access grant may be unable to approve; the install test decides whether a team role is needed.
✓ an item past its due date and not submitted goes overdue and escalates through the existing rules, on-call routing included.
✓ approving an inspection whose `overall_result` is `fail` notifies the assigned team and creates a linked follow-up in a configured workflow, set up as an automation rule, with no module import.

R7: The module is generic.
✓ a railway pack and a telecom pack both install on the same module version with seed and pack data only; no vertical term appears in `modules/inspection/`.
✓ at 390px width an approver can open an item, read its summary and the link to the product, and approve or return it, without scrolling sideways.

R8: The module works without a capture product.
✓ a supervisor or admin can create an item, and people can move it through every state, with no source block and no contract call.
✓ such an item carries no result, so no follow-up is created from one; a person creates a follow-up by hand.
✓ the review screen says the result is empty because no product sent it, so a reviewer does not read the gap as a pass.

R9: Tenant isolation holds.
✓ every query carries the tenant filter; the isolation suite covers the new entity type.
✓ another tenant's item returns 404.

## §V Invariants

- no domain TypeScript in `modules/inspection/`; only seed SQL, a README and the stub.
- no railway, telecom or customer term in the module's seed; vertical words live in packs only.
- the capture product holds the checklist and the full evidence; OpenWind holds the work item and what it accepted.
- a service never makes a decision; a person decides.
- the approver of an inspection is never its submitter.
- a decision keeps what it was made on; a later source update never rewrites it.
- a copied field is written only by a source update.
- a replayed request never creates a second record, transition or approval.
- the module imports no other module.

## §T Tasks

| id  | task                                                                                                                                                                                   | phase | status | depends                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ------------------------------------------- |
| T0  | owner decisions still standing: optional module (ADR-005), a solution pack for vertical content (#1474), the line (#1465)                                                              | 1     | done   | —                                           |
| T1  | `/spec-review` this spec; correct anything the review finds                                                                                                                            | 1     | todo   | T0                                          |
| T2  | seed: `001_entity_types.sql` for `inspection` (fields, copied-fields list, sensitivity)                                                                                                | 1     | todo   | T1                                          |
| T3  | seed: `002_workflow.sql` (`inspection_flow`, transitions, segregation of duties; the service-permitted flags wait for T12)                                                             | 1     | todo   | T2                                          |
| T4  | seed: automation rules (notify on submit; follow-up on fail through `create-entity`) and view configs                                                                                  | 1     | todo   | T3                                          |
| T5  | module catalog entry and its test, README, stub, isolation tests for the new entity type and the hand-made path (R8); confirm the install route's "installing admin owns the workflow" | 1     | todo   | T4                                          |
| T6  | test the supervisor with only an access grant (ADR-006 limit) and decide whether a team role is needed                                                                                 | 1     | todo   | T5                                          |
| T7  | admin-ui walk-through of the review at 390px (R7)                                                                                                                                      | 1     | todo   | T5                                          |
| T8  | contract tests with a stand-in capture product: create, start, submit, decide, event, write-back, source change during a decision (R3 to R5)                                           | 2     | todo   | T5, T12                                     |
| T9  | two private solution packs (railway, telecom) that install with data only; the genericity test (R7)                                                                                    | 3     | todo   | T5, #1474                                   |
| T10 | docs for the gate: week-log entry, roadmap row, changelog fragment                                                                                                                     | 1     | todo   | T5                                          |
| T11 | owner: reword ADR-020 Amendment 1's inspection row to the review-pack scope, and write the line ADR                                                                                    | —     | owner  | —                                           |
| T12 | seed: service-permitted flags on start and submit, and deciding outcomes on approve and return; needs contract T20 and #1473's verb gate                                               | 2     | todo   | T3, the contract build, transition-outcomes |

phase gate: all unit and isolation tests pass before the next phase. Phase 1 needs no contract build. Phase 2 needs the integration contract's build (its §T) and transition-outcomes. Phase 3 needs #1474. Nothing here is scheduled: this spec is for review before any task plan or implementation, as at #1442.

## Questions

| id  | question                                                                                                                                                                                                                        | who   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Q-1 | Answered 2026-12-25 (owner): OpenWind uses `evidence-on-close` on approve: the hash of each accepted file, who accepted it and when, never a copy of the product's checklist or photos.                                         | owner |
| Q-2 | The module's name and slug (`inspection`) are provisional; the product names are open.                                                                                                                                          | owner |
| Q-3 | When does capture inside OpenWind return? The line decision says only for a customer with no source system, or a second pack that needs it. Until one exists, it does not.                                                      | owner |
| Q-4 | Answered 2026-12-25 (owner): yes. `findings` and `subject_title` are tagged `pii` by default, so the contract redacts them in every third-party read and outbound event; a pack that knows its text is clean may clear the tag. | owner |

## M What moved out

Each item of the first version, and where it went. The ids are the first version's gap (G), decision (D), task (T) and proposal (P) numbers.

| first version                                                                                                                                | now                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G12 worker scoping (D10, P5)                                                                                                                 | stays, generic: #1514. Not needed by this module, which has no worker in OpenWind.                                                                                                      |
| G13 solution packs (D11, P4)                                                                                                                 | stays: #1474 (ADR-022 Amendment 2)                                                                                                                                                      |
| G14 enforced read-only and stamped times (D14)                                                                                               | stays, generic: #1515. The start and submit times come from the transition history meanwhile.                                                                                           |
| G15 an assignee condition (D15)                                                                                                              | stays, generic: #1516. Not needed by this module, whose start and submit are service-permitted.                                                                                         |
| G2, G3, G11, G18 group-schedule fan-out, checklist authoring on the rule, one inspection per cycle (D2, D13, D18, P2, T9)                    | not built in OpenWind. The capture product's plan creates the task; the contract's one open item per source record covers items it creates. The ADR-017 addendum was withdrawn (#1478). |
| G8, G10 locked column and every-row condition (D6, P3, T17)                                                                                  | not built. The capture product validates its own checklist. The ADR-026 Amendment 2 was withdrawn (#1478).                                                                              |
| G1, G16, G17, G19 file metadata, evidence policy, who may see capture details, forensic retention (D1, D8, D16, D17, D19, P1, T13, T19, T21) | not built in OpenWind. The product keeps its evidence and its files. On approve OpenWind keeps only what `evidence-on-close` defines (hash, who accepted, when), per Q-1.               |
| G4 to G7, G9 offline pull, definition versions, retries, resumable upload, row comparisons (D3 to D5, D8, T10, T14)                          | the capture product and its client. The mobile code comparison of 2026-12-27 judges the team's code as a possible shared kit.                                                           |
| entity `inspection_subject`, subject lookup and loading (R2, D7, T12, T18)                                                                   | gone. The subject is the product's record; the item carries its title and code as copied fields and the link back.                                                                      |
| checklist, photo, offline and conflict requirements (first R6 to R8, R12 to R14)                                                             | the capture product. The item holds only the summary.                                                                                                                                   |
| catalog entry and optional class (D9, D12, P6)                                                                                               | stays: T5. The ADR-020 row is the owner's (T11).                                                                                                                                        |

## §B Bugs / Backprop Log

| id  | what failed                                                  | root cause                                                                                         | promoted to §V?                                      |
| --- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| B1  | the first spec assumed `agent` is scoped to assigned records | read from a comment, not from `list.ts`: `agent` is privileged                                     | no longer in this module; tracked in #1514           |
| B2  | the first spec used demo packs as the production mechanism   | reused the name without reading its scope (sandbox-only)                                           | yes: §C vertical content, #1474                      |
| B3  | the first spec said "seed plus stub only"                    | the module catalog is TypeScript with a pinned test                                                | yes: R1, T5                                          |
| B4  | the first spec said the two times are engine-written         | copied from a seed comment; `readOnly` is a form hint, never enforced                              | no longer in this module; tracked in #1515 and #1455 |
| B5  | the first spec said only the assignee can start and submit   | assumed an assignee condition; the engine has none                                                 | no longer in this module; tracked in #1516           |
| B6  | the first spec grew to 19 engine gaps for one module         | it put the capture channel inside OpenWind; the line decision of 2026-12-24 puts it in the product | yes: §C the line, §V                                 |

---

_spec is source of truth — update as decisions are made_
