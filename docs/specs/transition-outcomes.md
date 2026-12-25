# Transition outcomes

> A workflow can say what each transition means (approved, returned, rejected, cancelled, completed),
> so reports, events and decision rules can rely on it instead of on state names.

status: review
created: 2026-12-24
updated: 2026-12-25
issue: #1592 (part of #1505); split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish)

---

## §G Goal

Today a transition is only a move between two states; nothing says that a move from `legal_review`
to `rejected` is a rejection. Done means a workflow declares an outcome on any transition, and the
platform records and exposes it everywhere a transition is shown or sent. A **deciding transition** is
one whose outcome is `approved` or `rejected`. The integration contract builds on that definition:
R6 and R7 (a decision keeps what it was made on), D9 and R17 (a service never decides), and T8. So does
ADR-012 Amendment 2 decision C2.

Until this spec's build lands, no transition declares an outcome, and the contract's D9 treats every
transition into a terminal state as deciding. This spec keeps that rule for transitions that declare no
outcome (R5) and adds the outcome-based rule beside it.

## §C Constraints

| constraint   | value                                                                                                                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stack        | workflow engine configuration (seed SQL, the workflow API or the workflow editor); no TypeScript in `modules/` (ADR-004)                                                                                                                                                               |
| outcomes     | `approved`, `returned`, `rejected`, `cancelled`, `completed`, or none. The set is fixed by the platform; a tenant cannot add one                                                                                                                                                       |
| tenancy      | the outcome lives on `workflow_transitions` (RLS under ADR-007) and on the recorded transition event (`workflow_events`, ADR-001 Amendment 1); both stay tenant-scoped with an explicit tenant filter, and both get isolation tests                                                    |
| service flag | D9 and V6 of the integration contract stand unchanged: a deciding transition, or a transition into a terminal state with no outcome, can never be `servicePermitted`                                                                                                                   |
| out of scope | parallel approval (#65); quorum rules; any outcome beyond the five; reports or dashboards by outcome (the recorded outcome makes them possible; building them is MIS work under 3G); automation triggers that filter on outcome; adopting outcomes in existing modules' seed SQL (Q-4) |

## §I Interfaces

| surface                                               | change                                                                                                                                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| workflow transition read, create, update, canvas save | optional `outcome`: one of the five, or `null`. Reads also return `deciding` (boolean), worked out from the outcome by the platform; it cannot be written |
| seed SQL and solution packs                           | an `outcome` column on `workflow_transitions`, nullable, checked against the five values                                                                  |
| recorded transition (timeline, audit entry)           | the outcome the transition had when it ran                                                                                                                |
| internal `workflow.transitioned` event                | `outcome` when there is one                                                                                                                               |
| contract `work_item.transitioned` and write-back      | `outcome` when there is one (an additive change under the contract's D6)                                                                                  |
| admin list of service-permitted transitions           | every transition in the tenant flagged `servicePermitted`, with its workflow, states, label and outcome (R6)                                              |

## §R Requirements

R1: A transition may declare one outcome.
✓ A transition saved with an outcome returns it on read, through the API and the workflow editor.
✓ Saving a transition with a value outside the five returns 422 naming the transition; this holds for
create, update and the canvas save.
✓ A transition saved without an outcome reads back as `null` and behaves exactly as today.
✓ A seed or pack row with a value outside the five is refused by the database.

R2: The outcome is recorded with the transition, as it was when the transition ran.
✓ Executing a transition with an outcome records it on the transition event and in its audit entry,
and the work item's timeline shows it.
✓ Changing a transition's outcome later does not change the outcome recorded on events already
written.
✓ The internal `workflow.transitioned` event carries `outcome` when there is one.
✓ The contract's `work_item.transitioned` carries `outcome` when there is one, and the write-back
fields gain `outcome`.

R3: Changing an outcome is audited.
✓ Setting, changing or clearing a transition's outcome appears in the workflow's audit history, as a
change to `servicePermitted` or `requiresComment` does.

R4: Whether a transition is deciding has one definition.
✓ A transition read returns `deciding: true` exactly when its outcome is `approved` or `rejected`, and
`false` otherwise, including when it has no outcome.
✓ Every rule that depends on a decision (the contract's D9 save check, R6's version check, R7's flag)
gives the same answer as that field for the same transition; a test changes a transition's outcome and
checks each rule follows it.

R5: A state change that does not run a declared transition is classed by the workflow's transitions.
A bulk state change (`POST /entities/bulk/state`) and an admin state override (`override-state.ts`)
move a work item without naming a transition, so they have no outcome of their own. Proposed answer to
Q-2, pending the owner:
✓ A bulk or override move from state A to state B is deciding if any transition of the workflow from A
to B is deciding, and records that outcome (or, where those transitions disagree, the deciding one).
✓ A bulk or override move that matches no transition, or only transitions with no deciding outcome,
records no outcome.
✓ An admin override into a terminal state stays covered by the contract's R6 as it is written today,
whatever this rule returns.

R6: Transitions already flagged service-permitted are reviewed when outcomes arrive (contract R17).
✓ A tenant admin can list every transition in the tenant flagged `servicePermitted`, with its workflow,
from and to states, label and outcome; another tenant's transitions never appear (isolation test).
✓ Saving a deciding outcome on a flagged transition clears the flag in the same save, the response says
so, and the cleared flag appears in the workflow's audit history. It does not return 422.
✓ Marking a transition that already has a deciding outcome as service-permitted still returns 422
naming the transition (contract R17).

## §V Invariants

- V1: An outcome is configuration, never inferred from a state's name.
- V2: Whether a transition is deciding is worked out from its outcome by the platform in one place;
  no rule decides it from state names or from its own copy of the outcome list.
- V3: A recorded transition keeps the outcome it ran with; editing the workflow never rewrites history.
- V4: A transition with a deciding outcome is never `servicePermitted` (contract V6).

## Questions

| id  | question                                                                                                                                                                                                                                                                                                                                       | proposed answer                                                                                                                                                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-1 | Once outcomes exist, is a transition into a terminal state that declares **no** outcome still deciding for R6 and R7 (the version check and the post-decision flag), or only for D9 (the service flag)? As written, R6 and R7 apply only to `approved` and `rejected`, so a workflow that never declares outcomes gets no version check at all | Keep D9's terminal rule (already in the contract). For R6 and R7, treat a terminal transition with no outcome on a **source-linked** work item as deciding too, so an unlabelled workflow is safe by default; a workflow opts out by declaring `completed` or `cancelled`. Needs a matching line in the contract's R6 and in C2 |
| Q-2 | How is a bulk state change or an admin override classed, since neither names a transition? Without a rule, a bulk move into the "approved" state skips R6's version check                                                                                                                                                                      | R5 as written: deciding if any workflow transition between the same two states is deciding                                                                                                                                                                                                                                      |
| Q-3 | May `completed` or `cancelled` sit on a transition into a non-terminal state, and `approved` or `rejected` on one into a terminal or non-terminal state alike?                                                                                                                                                                                 | Yes to all; an outcome says what the move means, not where it lands. `approved` into a non-terminal state (manager approves, finance reviews next) is common. No save-time pairing check                                                                                                                                        |
| Q-4 | Which existing modules adopt outcomes, and when? T8 is useful only where a workflow declares them                                                                                                                                                                                                                                              | vendor-approval first (its approve and reject transitions), in its own module PR after T3; other modules opt in when they need it. Not part of this spec's build                                                                                                                                                                |
| Q-5 | How do admins get the list in R6: a standing admin list, or a one-time notice at release?                                                                                                                                                                                                                                                      | A standing filter on the workflow editor's transitions list plus the tenant-wide list in R6. A one-time notice adds nothing a standing list does not                                                                                                                                                                            |
| Q-6 | Is this ADR-level?                                                                                                                                                                                                                                                                                                                             | Likely an amendment to ADR-002 (what a transition declares), next to evidence-on-close's; a human decides and writes it. ADR-012 Amendment 2 C2 already cites this spec for the meaning of "deciding"                                                                                                                           |

## §T Tasks

| id  | task                                                                                                                                                                                                     | phase | status | depends |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ------- |
| T1  | Owner sign-off on this spec and answers to Q-1 to Q-6; `/spec-review` (done 2026-12-25); any ADR text written by a human (Q-6)                                                                           | 0     | todo   | —       |
| T2  | Outcome column with a check on the five values; the API, canvas save and editor, with 422 on an unknown value; `deciding` on read; audit of outcome changes; locale strings; isolation test (R1, R3, R4) | 1     | todo   | T1      |
| T3  | Record the outcome on the transition event and audit entry; timeline; internal event, `work_item.transitioned` and write-back field; bulk and override classing (R2, R5)                                 | 1     | todo   | T2      |
| T4  | Clear the service flag on a deciding outcome; the tenant's list of flagged transitions; isolation test (R6); D9's save check reads `deciding` (R4)                                                       | 1     | todo   | T2      |

Phase 1's gate: workflow-engine and API tests, the isolation suite and the admin-ui locale test pass.
Once T3 and T4 are done, the contract's T8 can start.

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
