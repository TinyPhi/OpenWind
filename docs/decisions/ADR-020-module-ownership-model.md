# ADR-020: Module Ownership Model — Coordination-Native Modules vs. Domain-Deep Verticals

**Status:** Accepted (owner, 2026-12-21, as written; drafted 2026-09-28, direction confirmed 2026-09-18 in #622). It describes shipped behaviour. OQ-1 to OQ-4 below stay open with their proposed answers.  
**Date:** 2026-09-28.  
**Deciders:** Engineering Lead; accepted by the project owner on 2026-12-21.  
**Related to:** ADR-004 (config-first module design), ADR-005 (core vs. optional modules),
ADR-009 (connector runtime / webhook gateway), ADR-016 (on-call routing), ADR-017 (temporal
scheduler), ADR-031 (the line), issue #622 (direction), #606 / #680 (first case), #613 (3H tracker), #673 (module
upgrade workflow), #695 (ADR backlog).  
**Supersedes:** —  
**Superseded by:** —  
**Amended by:** Amendment 1 (2026-12-23, Accepted), at the end of this document

> **Update (2026-12-23).** OQ-1, OQ-3 and OQ-4 are accepted as proposed, and OQ-2's class and origin are answered (owner decisions under each question). No open question remains.

---

## Context

### Problem — No rule for which modules the platform owns, or how deep they go

The repository ships nine modules under `modules/`, each seed SQL plus a one-line stub
`src/index.ts` (ADR-004). the module catalog (`MODULE_CATALOG` in `packages/db/src/module-catalog.ts`, synced by the migration role since ADR-005 Amendment 1) registers seven as `category: "core"` (helpdesk, crm,
hrms, reimbursements, projects, invoicing, procurement) and two as `category: "optional"` (tender,
vendor-approval). ADR-005 introduced the `core`/`optional` split, but it answers only "does this
module auto-install on tenant creation?" It says nothing about:

- which kinds of module the platform should build and maintain as first-party product;
- how deep a module may grow (a thin approval workflow vs. a full departmental system with
  master data and sub-processes);
- when a new capability belongs in an existing module vs. a new one.

Without that rule, every module proposal is judged ad hoc. Two failure modes are both live
(#622): speculative depth investment in single-department modules that no current tenant has
asked for, and the opposite correction, freezing modules that serve a real tenant in production.

### How this came up

#622 opened on 2026-09-18 as a narrow proposal to reclassify `procurement` from `core` to
`optional`. It broadened the same day into the question of what the platform should own. The
direction recorded there, which the project owner confirmed on 2026-09-18, splits modules
along a different axis from `core`/`optional`:

- **Coordination-native modules**: route an action or decision between people and roles across
  departments. Own these outright.
- **Domain-deep verticals**: model one department's specialized data and sub-processes. Build them
  bespoke when a customer asks, not speculatively. Do not freeze them either.

The owner refined an initial "freeze CRM/HRMS/procurement investment" recommendation into
"demand-gated bespoke builds" (#622, _idea-refine outcome_). The existing CRM/HRMS/procurement
modules were built for a pilot customer's actual needs, not as speculative platform bets.

### The first concrete case — vendor approval (#606, merged in #680)

3H Phase 1 (#606) needed a sequential cross-department approval chain: Draft → IT Security
Review → Legal Review → Pending Final Approval → Approved / Rejected. Each stage is gated by a
department role (`it_security`, `legal`, `finance_approver`) and carries a 48h review SLA
(`docs/specs/vendor-approval.md` §C). The obvious alternative was to extend `modules/procurement`.
Its seed already has a Purchase Order workflow (Requested → Under Review → Approved → Ordered →
Received / Rejected, single `admin` approver; `modules/procurement/seed/001_seed.sql:35-50`).
But it has no `vendor` entity type. `vendor` is a plain `text` field on Purchase Order (`:14`),
even though the stub comment in `modules/procurement/src/index.ts` lists "Vendor, RFQ".

On 2026-09-18 the #606 decision thread chose "a new, small module (not bolted onto
`modules/procurement`)". #680 merged it on 2026-09-28 as `@modules/vendor-approval`,
`category: "optional"`, config only (`modules/vendor-approval/seed/001–004`). This ADR
generalizes that precedent.

### What already exists that this ADR builds on

- ADR-004: modules are configuration, and anything config cannot express becomes an engine
  primitive, never module code (Decision item 6).
- ADR-009: the connector runtime and webhook gateway, the integration path for records whose
  source of truth lives outside the platform.
- ADR-016 / ADR-017: on-call routing and the temporal scheduler. These are coordination
  capabilities delivered as packages (`packages/teams`, `packages/scheduler`) rather than modules,
  which makes them precedent for treating coordination as the platform's own concern.
- Open issue #673: no mechanism exists yet to apply new seed rows to tenants that already have a
  module installed.

---

## Decision

### Decision 1 — Classification criterion: coordination-native vs. domain-deep

A module is **coordination-native** when all of these hold:

1. Its main job is moving a record between roles or departments: approval, review, handoff,
   escalation, acknowledgement.
2. Its data model is thin. It holds the record being coordinated and the fields the decision
   needs, not a department's master data or sub-ledgers.
3. It is fully expressible in the three engines (entity types, workflow states/transitions with
   role guards and SLAs, automation rules) with no engine change specific to one tenant.
4. It still works when the underlying record comes from an external system through ADR-009
   (for example `source_system` / `external_ref` on `vendor`; `docs/specs/vendor-approval.md` §D2).

A module is a **domain-deep vertical** when its value lies mainly in one department's
specialized data and processes, such as master data, catalogues, multi-entity sub-processes
(RFQs, payroll, pipelines) or department-specific reporting, i.e. the scope of a dedicated
single-department system.

The class is recorded in this ADR's catalogue (below), not in schema. It is independent of
ADR-005's `category`. `category` controls auto-install; class controls ownership and investment.

**Provisional catalogue.** #622 names only the helpdesk/approvals side and CRM/HRMS/procurement
explicitly; rows marked _proposed_ come from applying the criteria to each module's seed. Humans must
confirm every row at acceptance (OQ-1, OQ-2).

| Module            | `category` (today) | Proposed class                        |
| ----------------- | ------------------ | ------------------------------------- |
| `helpdesk`        | core               | Coordination-native                   |
| `vendor-approval` | optional           | Coordination-native                   |
| `reimbursements`  | core               | Coordination-native (proposed, OQ-1)  |
| `crm`             | core               | Domain-deep vertical (bespoke)        |
| `hrms`            | core               | Domain-deep vertical (bespoke)        |
| `procurement`     | core               | Domain-deep vertical (bespoke)        |
| `invoicing`       | core               | Domain-deep vertical (proposed, OQ-2) |
| `projects`        | core               | Domain-deep vertical (proposed, OQ-1) |
| `tender`          | optional           | Domain-deep vertical (proposed, OQ-2) |

> **Note (2026-12-23).** The inspection module spec (PR #1442) proposes `inspection` as an `optional`, coordination-native module. No row is added here until that spec is accepted and the owner accepts Amendment 1 (Proposed, at the end of this document).

**Boundary rule (proposed).** The four coordination-native criteria are conjunctive, so a module
that fails any one of them is treated as domain-deep for ownership purposes. It is then maintained
on demand, not owned outright. ADR-031 Decision 3 adds two further tests for the public
catalogue. Applying the criteria to each seed:

- `reimbursements` meets 1–3. One thin `Expense Claim` type with six fields and no master data.
  Its workflow hands the record across roles: `user` submits, only `admin` approves, rejects
  (comment required) or marks paid (`modules/reimbursements/seed/001_seed.sql`). Criterion 4 holds
  because claims can originate in an external expense tool.
- `projects` fails 1. Every one of its eight `Task` transitions is `admin`/`agent`, with no
  handoff to another role and no SLA. `story_points` and a backlog/review pipeline make it one
  team's work tracker (`modules/projects/seed/001_seed.sql`).
- `invoicing` fails 1. Every transition is `admin`/`agent` and there is no approval step. The
  `Invoice` lifecycle (sent → viewed → paid/overdue) is the finance team's receivables record, and
  deepening it means line items, tax and payment ledgers, which are sub-ledgers
  (`modules/invoicing/seed/001_seed.sql`).
- `tender` fails 1 and 2. Its seven-state bid-preparation pipeline is `agent`/`admin` throughout.
  It carries specialised bid data (BOQ file, eligibility, certifications, `financial`-tagged
  finance details) and a multi-entity sub-process: a costing child ticket spawned by a
  `create_child` rule (`modules/tender/seed/001–003`). ADR-005 plans a further issuing side.

### Decision 2 — Ownership consequence of each class

- **Coordination-native modules are owned outright by the platform.** Their seed config is
  first-party product. The platform team maintains it, reviews it with the same rigor as engine
  code, and evolves it without a specific customer request. Roadmap work under 3H (#607–#612)
  targets this class.
- **Domain-deep verticals are maintained as customer-driven configuration.** Seed changes happen
  in response to a concrete customer requirement. A proposal to deepen one is checked against
  "which real customer needs this," not accepted as general platform investment.
- **The upgrade path is the same for both classes and remains open.** Seed files are idempotent
  on first install, but nothing propagates new seed rows to already-installed tenants (#673).
  Some seeds reset tenant-editable config when re-run. For example, `procurement` deletes and
  re-inserts its workflow states and transitions (`modules/procurement/seed/001_seed.sql:31-33`).
  Until #673 lands, any seed change to an installed module must ship with an explicit backfill
  note in its PR (PR-template line, OQ-4). This ADR does not choose the #673 mechanism.

> **Update (2026-12-23).** #673 is closed. The per-tenant version table exists (migration 0182, #1386) and the upgrade spec is accepted (#1253, still open), but there is no upgrade runner and no upgrade file yet. So this Decision's backfill-note rule still applies.

### Decision 3 — New flagship workflows ship as separate `optional` modules

A new coordination-native workflow ships as a **new module with `category: "optional"`**. It does
not extend an existing module that was built for a specific customer's domain, even when the two
share a noun (vendor, purchase order). Reasons:

- **Blast radius.** Every `core` module auto-installs on every new tenant (ADR-005). Extending one
  changes what all future tenants receive by default and, once #673 exists, possibly what existing
  tenants receive as well. A separate `optional` module affects only the tenants that install it.
- **Seed safety.** Re-running an existing module's seed to add states can overwrite tenant
  workflow edits (Decision 2). A new module has no installed base to overwrite.
- **Shape mismatch.** Vendor approval needed a first-class `vendor` entity, three department
  roles and per-stage SLAs. The Purchase Order workflow has none of these, so extending it would
  likely have required reshaping a live production workflow rather than only adding config.
- **Precedent.** ADR-005 already ratified `tender` as a standalone optional module "not folded
  into `@modules/procurement`". #680 follows the same shape.

Promoting a coordination-native module from `optional` to `core` is a separate ADR-005
amendment, not decided here (Deferred).

### Decision 4 — Domain-deep verticals: built on a concrete ask, config-first, engine-last

A domain-deep vertical, or a deepening of an existing one, is built only against a **concrete,
named requirement from a tenant** (proposed definition in OQ-3). It is neither frozen nor speculative. When one is built:

1. It is seed configuration per ADR-004. There is no TypeScript in `modules/`, no module routes
   and no module tables.
2. The ADR-004 script action and plugin escape hatches apply unchanged.

   > **Note (2026-12-23).** The `script` action was never built and ADR-004 Amendment 1 withdrew it. Only the plugin escape hatch and new engine primitives remain.

3. An engine primitive is added only when config genuinely cannot express the need. It follows
   ADR-004 Decision item 6 (engine PR, tests, ADR entry) and must be generic across tenants. An
   engine feature that only one vertical can ever use is a signal to reconsider the plugin path.
4. Where the customer already runs a dedicated system for that domain, prefer an ADR-009
   connector feeding a coordination-native module over rebuilding that system as seed config.

### Decision 5 — Existing bespoke modules remain production configuration

`crm`, `hrms` and `procurement` were built for a pilot customer's actual requirements (#622);
`invoicing` and `tender` were built on spec, with no partner asking (OQ-2). They are **real production configuration, not a sandbox or a reference sample.**
Concretely:

- They are not deprecated, frozen, migrated or reclassified by this ADR. Their `category` stays
  as `MODULE_CATALOG` has it today.
- Changes follow normal review, test and isolation rules and the #673 caveat (Decision 2); they
  are not an experimentation area for coordination-native features (Decision 3).
- Whether any of them should eventually become connector-backed rather than native is deferred.

---

## Consequences

### Positive

- Module proposals get a stated test (Decision 1) instead of ad hoc judgment.
- Coordination-native work concentrates on what the three engines express natively. That
  reinforces ADR-004 rather than straining it.
- New flagship workflows ship with zero impact on tenants that do not install them.
- Existing bespoke modules keep a clear maintenance contract instead of an ambiguous "frozen"
  status.

### Negative and mitigations

- **Duplicate nouns across modules** (`vendor` in vendor-approval; a `vendor` text field on
  Purchase Order). Mitigation: acceptable while the modules serve different workflows. Unifying
  them is deferred until a tenant installs both and needs linkage, which would use the
  entity-engine relations API, not cross-module imports.
- **Classification is a judgment call** at the boundary (`projects`, `reimbursements`).
  Mitigation: the catalogue is ADR-owned and each row is confirmed by a human; the proposed
  boundary rule (Decision 1) resolves ties, and OQ-1/OQ-2 track the proposed rows.
- **The upgrade gap (#673) affects owned modules most**, because they evolve without a customer
  trigger. Mitigation: the Decision 2 backfill note until #673 lands, and #673 prioritized
  alongside 3H Phase 2+.
- **"Demand-gated" can drift into unbounded per-customer work.** Mitigation: Decision 4 keeps
  every build config-first and requires any engine addition to be generic across tenants.

---

## Deferred Decisions

| Deferred item                                                            | Trigger to revisit                                                             | Why deferred                                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Reclassify `procurement` (or `crm`/`hrms`) from `core` to `optional`     | Human decision on #622's narrow proposal; needs ADR-005 amendment              | `category` is orthogonal to class; changing it affects new tenants   |
| Promote `vendor-approval` (or later flagships) to `core`                 | Usage evidence from 3H Phase 4 (#612)                                          | Auto-install for all tenants needs evidence it is universally wanted |
| Connector-backed replacement of a native domain-deep vertical            | Flagship external-source work (#634) ships, or a tenant asks for it concretely | Depends on real usage data; no current requirement                   |
| Linking duplicate entities across modules (e.g. vendor ↔ Purchase Order) | A tenant installs both modules and needs cross-references                      | No current tenant requirement; relations API already exists          |
| Module upgrade mechanism for installed tenants                           | #673                                                                           | Separate engineering decision; affects all modules equally           |
| Recording class in schema (e.g. a `modules.ownership` column)            | Tooling or UI needs to branch on class                                         | Documentation-only classification is sufficient today                |

---

## Open Questions

### OQ-1: Is each catalogue row in Decision 1 correct, especially `projects` (undecided) and `reimbursements` (coordination-native)?

**Status:** Accepted (owner decision 2026-12-23)

**Proposed:** `reimbursements` is coordination-native and `projects` is domain-deep, under the boundary rule. Why: the seeds meet or fail criterion 1 as shown under the catalogue, and #622 names neither module. Needs human confirmation of both rows and of the boundary rule itself.

**Owner decision (2026-12-23, in conversation; linked from the index):** accepted: `reimbursements` is coordination-native, `projects` is domain-deep, and the boundary rule stands.

### OQ-2: Are `invoicing` and `tender` domain-deep, and were they built for the same pilot requirements as CRM/HRMS/procurement?

**Status:** Accepted (owner decisions 2026-12-23): the class, and the origin

**Proposed (class):** both are domain-deep. Both fail criterion 1, and `tender` also fails 2. Needs human confirmation. **Still open (origin):** git history cannot answer it, because the earliest commit touching either module here is the docs commit `9192d9e` (2026-08-07). The project owner's statement on #622 closes it. It changes only Decision 5's wording, not the class.

**Owner decision (2026-12-23, in conversation; linked from the index):** the class is accepted (`invoicing` and `tender` are domain-deep). The origin is also answered: both were built on spec and no partner asked for either, so under Decision 4 they are speculative verticals and nothing further is built on them without a concrete ask.

### OQ-3: What counts as a "concrete ask" for Decision 4: a signed tenant, a named requirement, or an internal sponsor?

**Status:** Accepted (owner decision 2026-12-23)

**Proposed:** a concrete ask is a GitHub issue that (a) identifies an existing or contracted tenant as the requester (an internal reference is fine where the name is confidential), (b) states the requirement as acceptance criteria and (c) was confirmed by the project owner. An internal sponsor alone, or a hypothetical future tenant, does not qualify. Why: it can be checked at review time and leaves an audit trail on the issue, and it matches #622's "a real customer asks". Needs human confirmation.

**Owner decision (2026-12-23, in conversation; linked from the index):** accepted as proposed.

### OQ-4: Should the Decision 2 backfill note become a PR-template or guardrail check until #673 lands?

**Status:** Accepted (owner decision 2026-12-23); the PR-template line is added (PR #1512, 2026-12-25)

**Proposed:** yes, as a PR-template line only. Add an "If this PR touches `modules/*/seed/`" block to `.github/pull_request_template.md` asking how installed tenants receive the change (or "new installs only") and whether re-running the seed resets tenant-edited states or transitions (#673). The template is not a workflow file, so it is in scope. A CI guardrail in `scripts/check-contribution-guardrails.sh` runs from a human-owned workflow and is left to a human. Follow-up PR, not part of this ADR. Needs human confirmation.

**Owner decision (2026-12-23, in conversation; linked from the index):** accepted. The block is not yet in `.github/pull_request_template.md` (checked 2026-12-23); it is a small follow-up PR.

---

## Implementation status

- #680 (merged 2026-09-28) is the first application of Decisions 1 and 3: `@modules/vendor-approval`,
  `category: "optional"`, config only. Its live walk-through passed and #691 closed on 2026-12-25.
- There are no code or schema changes for this ADR itself. `MODULE_CATALOG` categories are
  unchanged. The #622 acceptance item "module-service.ts category updates (if any)" resolves to
  "none" unless a Deferred reclassification is later accepted.
- On acceptance (2026-12-21): the 3H row in `docs/tracker/roadmap-tracker.md` and CLAUDE.md cite ADR-020 as
  accepted, and #622's ADR criterion is ticked. The routing to this ADR for `modules/` is in the "Read when
  touching" table of `docs/decisions/README.md`.

---

## Amendment 1 (2026-12-23): `inspection` joins the catalogue

**Status:** Accepted (owner, 2026-12-23: approval is acceptance; [decision comment](https://github.com/TinyPhi/OpenWind/pull/1460#issuecomment-8003439703)), with [owner's answers](https://github.com/TinyPhi/OpenWind/pull/1460#issuecomment-7998063253). Drafted at the owner's instruction on 2026-12-23 from decisions D9 and D12 of the inspection module spec (PR #1442). The row is added to the catalogue above when the module is built; nothing is built yet.

**Amends:** the provisional catalogue in Decision 1, and applies Decisions 2 and 3 to one new module. Criterion 3 of Decision A2 was reworded on 2026-12-25 to match ADR-031.

### Context

The inspection module spec proposes a generic module for scheduled checks on things in the field: a checklist per inspection, a supervisor review, photo evidence, a recurring cycle. Its content for a given industry (railway, telecom) is not part of the module; it ships as a private pack. The owner decided on 2026-12-22 that it is a public module under `modules/`, in the same shape as `vendor-approval`, and that it is `optional` with a minimum plan of standard. The catalogue needs the owner's classification before any platform investment is committed to it, because Decision 2 makes a coordination-native module the platform's to maintain without a customer request.

### Decision A1 — the catalogue row

| Module       | `category` (today) | Class                                 |
| ------------ | ------------------ | ------------------------------------- |
| `inspection` | optional           | Coordination-native (Amendment 1, A2) |

`category` is `optional`, as Decision 3 says for a new coordination-native workflow. Promoting it to `core` stays a separate ADR-005 amendment.

### Decision A2 — the four criteria applied

The criteria are conjunctive (the boundary rule), so a failure on any one makes the module domain-deep. Read against the spec:

1. **Moves a record between roles.** Holds (owner, Q-A1). The module's own job is an inspection record that goes from `scheduled` to `in_progress` to `submitted`, then `approved` or `returned` (or `cancelled`), with a supervisor who is not the person who submitted it. The capture on a phone is done by a separate client and is not part of the module.
2. **Thin data model.** Holds (owner, Q-A2). Two entity types: the inspection, whose checklist is a line-items table, and a subject record that is a thin reference (a code, a name, a kind, a place, a `parent_code`, a `qr_payload`, `source_system` and `external_ref`). The register of the things themselves stays in the source system.
3. **Expressible in the three engines, with no engine change specific to one tenant.** Holds. The module is a review pack: a supervisor approves or returns, and the outcome goes back to the capture product as an event. The engine work it needs is generic and serves every template: worker scoping per workflow, an assignee condition, enforced read-only fields and packs for real tenants. Group-schedule fan-out, the locked column and file metadata are not built in OpenWind (ADR-031).
4. **Works when the record comes from an external system.** Holds. The subject carries `source_system` and `external_ref`, as `vendor` does in vendor-approval.

### Decision A3 — what classification commits the platform to

Under Decision 2 the platform owns the module's seed outright and evolves it without a specific customer request, and reviews it as it reviews engine code. It does **not** own vertical content: checklists, subject lists and rules for one industry stay in private packs, applied under ADR-022 Amendment 2. A pack that needs a field or a state the module does not have is a request for the module, not a fork of it.

### Consequences

- The catalogue entry is one new row in `MODULE_CATALOG` and the test that pins the optional list to `tender` and `vendor-approval` must be updated. This is build work for the inspection module, not for this amendment.
- A seed change to an installed `inspection` module follows Decision 2's backfill-note rule until the upgrade runner exists.
- The classification binds the platform's maintenance, not a customer's. A pack remains the customer's configuration.

### Open questions

**Q-A1: is criterion 1 satisfied, given that much of the value is capture in the field?** Status: answered (owner, 2026-12-23). Yes. The module is the record and its review, and the capture client is a separate product, so the module's own job is to move a record between roles, as A2 says. Had the owner read criterion 1 as the value of the whole offering, the module would be domain-deep and Decision 4 would apply.

**Q-A2: does a bulk-loaded list of subjects cross the "thin data model" line?** Status: answered (owner, 2026-12-23). No, while the subject stays a thin reference to a register that lives in the source system, as A2 says. Revisit if the subject gains a field beyond reference data (history, ownership, condition): past that point the module holds a department's master data, which criterion 2 excludes.
