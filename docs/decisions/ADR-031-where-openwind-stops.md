# ADR-031: Where OpenWind Stops — the Line Between the Process and the Thing

**Status:** Accepted (owner, 2026-12-25: approval of the pull request is acceptance), except Decision 7, which stays Proposed until the owner has taken it to the reviewer.
**Date:** 2026-12-25
**Deciders:** Project owner
**Tracking issue:** #1571 (number claimed there)
**Related to:** ADR-004 (config-first modules), ADR-020 (module ownership model and the catalogue), ADR-026
(line-items field), ADR-017 (scheduler), ADR-012 (partner API), ADR-022 (sandbox packs), ADR-030 (department roles)
**Supersedes:** —
**Superseded by:** —

---

## Context

### Problem

OpenWind runs work between people: who does what next, approvals, due dates, overdue and escalation, and an audit
of every decision. The inspection module spec (#1442) tested where that stops. It needed 19 engine gaps to cover
a field-inspection vertical alone: a schedule rule over a group of subjects, a locked checklist column with row
conditions, file metadata, worker-scoped views, and more. Each further vertical would add more, and the core would
carry all of them. Holding the held items and the inspection module's shape on one unanswered question left several
pieces of work waiting.

### What the options were

|             | A. OpenWind covers each vertical             | B. OpenWind runs the process; the domain product holds the thing                                                | C. Products stand alone                                      |
| ----------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| In one line | Seed plus engine features for every vertical | OpenWind holds the work item and the decision; a domain product holds the record and the capture                | Each product keeps its own workflow engine                   |
| Cost        | Every vertical widens the core for ever      | A contract to build and keep (#1472), and a customer who wants capture inside OpenWind gets a connected product | Several workflow engines; OpenWind loses its reason to exist |

The owner chose B on 2026-12-24, in the wording the reviewer gave. C was dismissed in a line: it throws the
platform away.

## Decision

### Decision 1 — the line

**OpenWind runs the process and holds the work item.** The process is who does what next, approvals, overdue,
escalation and the decision audit. The work item is its owner, due date, state, the decision, a hash and a
reference to any evidence, and a reference to the source record.

**OpenWind never holds the domain record, a domain calculation or a capture channel.** A _domain product_ is any
system that holds the thing and its evidence: AssetFlow, a capture app, or the customer's own CRM, accounting
tool, form app or spreadsheet. The product creates and updates the work item over the partner API (ADR-012,
amended by the integration contract, #1472). OpenWind sends the decision back as an event. It may write a status
and notes back into the customer's tool, and never into that tool's domain fields.

### Decision 2 — the rule for new platform capability

An engine or module-layer addition is allowed only if it **serves every template**, **needs no module-specific
code** and **replaces something done by hand**. The engine and module layer must shrink or stay flat as verticals
are added. A capability that only one vertical can use belongs in that vertical's domain product.

**This is the one bar.** Decision 3, test 6, and the return path in Decision 4 apply it and add no lower threshold. A
need from a second pack or a customer reopens the question, and the addition is built only if it then meets this
decision.

### Decision 3 — six tests for a module

A module stays in the public catalogue only if all six hold. The first four are ADR-020's criteria; the last two
are new.

1. It moves a record between roles.
2. Its data model is thin.
3. It is expressible in the three engines, with no engine change specific to one tenant.
4. It works when the record comes from an external system.
5. **New.** If the module were removed, the domain product would still hold the system of record.
6. **New.** No engine feature exists only for this module: each one it needs meets Decision 2.

The tests are conjunctive, as ADR-020's boundary rule says. A module that fails one is domain-deep and follows
ADR-020 Decision 4.

### Decision 4 — what is not built in OpenWind

These are not built, and the amendments that proposed them are withdrawn (done in #1478):

- group-schedule fan-out (ADR-017 addendum), because the capture product's plan creates the task;
- the locked column and `every_row` conditions (ADR-026 Amendment 2);
- file metadata (inspection spec P1 and T19). OpenWind keeps only the hash, who accepted and when
  (`docs/specs/evidence-on-close.md`), never the file.

Each can return as a new amendment when a customer with no source system, or a second pack, needs it, and it is
built only if it then meets Decision 2.

### Decision 5 — what is built either way

Worker scoping per workflow (#1514, deferred until a customer has field workers), an assignee condition
(#1516, merged), server-enforced read-only fields (#1515, option A taken: times read from transition history),
and solution packs (#1474). They are generic and serve every template.

### Decision 6 — the inspection module becomes a review pack

ADR-020 Amendment 1's inspection row is reworded to a small review pack: a supervisor approves or returns, and the
outcome goes back to the capture product as an event. Its criterion 3 no longer lists the three withdrawn items
(reworded in the same pull request that adds this ADR).

### Decision 7 — AssetFlow work orders (Proposed)

**Status of this decision only:** Proposed, until the owner has taken it to the reviewer, who has not seen it
(owner, 2026-12-25). Decisions 1 to 6 are accepted with the ADR.

**Option (b):** AssetFlow keeps assets, plans, meters, checklists, downtime and asset status. The work order is an
OpenWind task, so dispatch, SLA and escalation are OpenWind's. This needs a working calendar and pause on
OpenWind's SLA (wall-clock today), which is generic engine work with its own ADR, and a partial supersession of
AssetFlow's ADR-0008.

## Consequences

- The nine existing modules change not at all. The pilot partner's configuration stays protected by ADR-020
  Decision 5.
- OpenWind stands on its own: it connects the tools a customer already has, and the buyer compares it with Excel,
  email and WhatsApp groups.
- The integration contract (#1472) becomes load-bearing and must be versioned.
- A customer who wants capture inside OpenWind gets a connected product, not a feature.
- The backlog sorts into two lanes: the platform and the capture products.

## Alternatives rejected

- **A.** Fastest demo, but the core grows with every vertical and carries each one for ever.
- **C.** Several workflow engines, and the platform loses its reason to exist.

## Open questions

- **Q1: Decision 7.** Owner: the project owner. Answered 2026-12-25: the ADR is accepted with Decision 7 marked
  Proposed. Trigger to reopen: the owner has taken option (b) to the reviewer, and a customer needs work-order
  dispatch and SLA.
- **Q2: scope of Decision 4's "withdrawn".** Closed: done in #1478 for ADR-017 and ADR-026. This ADR records it and
  does not redo it.
- **Q3: the reviewer's four further decisions** (positioning, trust levels, the messaging provider and its cost,
  parallel approval #65). Owner: the reviewer. They follow and do not block this ADR.

## Not covered

- Naming. Products are prefixed TinyPhi; no naming work is blocked here.
- The front door (`<customer>.tinyphi.com`): a spike, decided after the first customer with several products.
