# Transition outcomes

> A workflow can say what each transition means (approved, returned, rejected, cancelled, completed),
> so reports, events and decision rules can rely on it instead of on state names.

status: approved
created: 2026-12-24
updated: 2026-12-26
issue: #1592 (part of #1505); split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish)
signed off: PrabhuVijit, 2026-12-25 (Q-1 to Q-8)
adr: ADR-002 Amendment 4, drafted in [adr-002-amendment-4-draft](adr-002-amendment-4-draft.md) for a human to place (Q-6)

---

## §G Goal

Today a transition is only a move between two states; nothing says that a move from `legal_review`
to `rejected` is a rejection. Done means a workflow declares an outcome on any transition, and the
platform records and exposes it everywhere a transition is shown or sent. A **deciding transition** is
one whose outcome is `approved` or `rejected`, or one into a terminal state that declares no outcome
(Q-1). A workflow makes a terminal transition non-deciding by labelling it `completed` or `cancelled`.
The integration contract builds on that definition:
R6 and R7 (a decision keeps what it was made on), D9 and R17 (a service never decides), and T8. So does
ADR-012 Amendment 2 decision C2.

Until this spec's build lands, no transition declares an outcome, and the contract's D9 treats every
transition into a terminal state as deciding. This spec keeps that rule for terminal transitions that
declare no outcome, for D9 and for the contract's R6 and R7 alike (Q-1), and adds the outcome-based
rule beside it.

## §C Constraints

| constraint   | value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stack        | workflow engine configuration (seed SQL, the workflow API or the workflow editor); no TypeScript in `modules/` (ADR-004)                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| outcomes     | `approved`, `returned`, `rejected`, `cancelled`, `completed`, or none. The set is fixed by the platform; a tenant cannot add one                                                                                                                                                                                                                                                                                                                                                                                                                          |
| tenancy      | the outcome lives on `workflow_transitions` (RLS under ADR-007) and on the recorded transition event (`workflow_events`, ADR-001 Amendment 1); both stay tenant-scoped with an explicit tenant filter, and both get isolation tests                                                                                                                                                                                                                                                                                                                       |
| service flag | no transition into a terminal state can be `servicePermitted`, whatever its outcome, as the engine enforces today (the save check and `SERVICE_NOT_PERMITTED_TERMINAL` at run time); a deciding transition into a non-terminal state cannot be either. An outcome never widens what a service may do (V5). This is narrower than the contract's V6 text, which would allow a terminal transition labelled `completed` or `cancelled`; the owner chose the narrower rule (Q-7), and the contract's D9 and V6 and ADR-012 Amendment 2 C2 now say so (#1614) |
| out of scope | parallel approval (#65); quorum rules; any outcome beyond the five; reports or dashboards by outcome (the recorded outcome makes them possible; building them is MIS work under 3G); automation triggers that filter on outcome; adopting outcomes in existing modules' seed SQL (Q-4)                                                                                                                                                                                                                                                                    |

## §I Interfaces

| surface                                               | change                                                                                                                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| workflow transition read, create, update, canvas save | optional `outcome`: one of the five, or `null`. Reads also return `deciding` (boolean), worked out from the outcome by the platform; it cannot be written   |
| seed SQL and solution packs                           | an `outcome` column on `workflow_transitions`, nullable, checked against the five values                                                                    |
| recorded transition (timeline, audit entry)           | the outcome the transition had when it ran                                                                                                                  |
| internal `workflow.transitioned` event                | `outcome` when there is one                                                                                                                                 |
| contract `work_item.transitioned` and write-back      | `outcome` when there is one (an additive change under the contract's D6)                                                                                    |
| admin list of service-permitted transitions           | every transition in the tenant flagged `servicePermitted`, with its workflow, states, label and outcome, and every flag cleared by R6 with when and by whom |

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
✓ A transition read returns `deciding: true` exactly when its outcome is `approved` or `rejected`, or
when it goes into a terminal state and has no outcome (Q-1); `false` otherwise. A terminal transition
labelled `completed` or `cancelled`, and a non-terminal one with no outcome, read `false`.
✓ On a source-linked work item, an unlabelled transition into a terminal state gets the contract's R6
version check and R7 flag, as an `approved` one does.
✓ Every rule that depends on a decision (the contract's D9 save check, R6's version check, R7's flag)
gives the same answer as that field for the same transition; a test changes a transition's outcome and
checks each rule follows it, through a named transition and through a bulk and an override move (R5).

R5: A state change that does not run a declared transition is classed by the workflow's transitions.
A bulk state change (`POST /entities/bulk/state`) and an admin state override (`override-state.ts`)
move a work item without naming a transition, so they have no outcome of their own (Q-2):
✓ A bulk or override move from state A to state B is deciding if any transition of the workflow from A
to B is deciding. Where exactly one deciding outcome joins A to B it records that outcome. Where both
an `approved` and a `rejected` transition join A to B, it records no outcome and is still treated as
deciding for the contract's R6 and R7.
✓ A bulk or override move that matches no transition, or only non-deciding ones, records no outcome
and is not deciding.
✓ An admin override into a terminal state stays covered by the contract's R6 as it is written today,
whatever this rule returns.

R6: Transitions already flagged service-permitted are reviewed when outcomes arrive (contract R17).
✓ A tenant admin can list every transition in the tenant flagged `servicePermitted`, with its workflow,
from and to states, label and outcome; another tenant's transitions never appear (isolation test).
✓ Saving a deciding outcome on a transition that is already flagged, without touching the flag, clears
the flag in the same save, the response says so, and the cleared flag appears in the workflow's audit
history. It does not return 422.
✓ Marking a transition that already has a deciding outcome as service-permitted still returns 422
naming the transition (contract R17).
✓ One save (create, update or canvas save) that sets a deciding outcome and `servicePermitted: true`
on the same transition returns 422 naming the transition, and stores neither. The two are never held
together, not even within one save.
✓ A cleared flag stays in the tenant list in R6's first criterion, with when and by whom, so the
tenant's admins can see why a service's transition now returns 403.
✓ A cleared flag notifies the people the API key expiry notice reaches, for each service key in the
tenant that holds `entity:ticket:transition`: the key's creator, and the tenant's current admins
instead only when the creator is no longer an admin (`apps/worker/src/api-key-expiry-worker.ts`)
(Q-8). For a key with no recorded creator (minted before migration 0053), the tenant's current admins are told
(Q-9), so no cleared flag goes unannounced.
✓ A terminal transition labelled `completed` or `cancelled` still cannot be marked service-permitted
(422 on save), and a service on one still gets 403 at run time (§C, Q-7).

## §V Invariants

- V1: An outcome is configuration, never inferred from a state's name.
- V2: Whether a transition is deciding is worked out by the platform in one place, from its outcome
  and whether its target state is terminal; no rule decides it from state names or from its own copy
  of the outcome list.
- V3: A recorded transition keeps the outcome it ran with; editing the workflow never rewrites history.
- V4: A transition with a deciding outcome is never `servicePermitted` (contract V6).
- V5: An outcome never widens what a service may do: no transition into a terminal state is ever
  `servicePermitted`, whatever its outcome.

## Questions

| id  | question                                                                                                                                                                                                                                                                                                                                                       | answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-1 | Once outcomes exist, is a transition into a terminal state that declares **no** outcome still deciding for R6 and R7 (the version check and the post-decision flag), or only for D9 (the service flag)? As written, R6 and R7 apply only to `approved` and `rejected`, so a workflow that never declares outcomes gets no version check at all                 | **Answered by the owner (PrabhuVijit), 2026-12-25:** yes, on a source-linked work item: an unlabelled transition into a terminal state is deciding for R6 and R7, and D9's terminal rule stays. A workflow opts out by labelling it `completed` or `cancelled` (§G, R4). That opt-out is one admin label deciding whether the version check applies; **the residual was accepted by the reviewer (abmish) on 2026-12-25** ([PR #1615 comment](https://github.com/TinyPhi/OpenWind/pull/1615#issuecomment-8070311971)). The contract's R6 and ADR-012 Amendment 2 C2 now say so (placed by a human in #1614) |
| Q-2 | How is a bulk state change or an admin override classed, since neither names a transition? Without a rule, a bulk move into the "approved" state skips R6's version check                                                                                                                                                                                      | **Answered by the owner (PrabhuVijit), 2026-12-25:** as R5 says: deciding if any of the workflow's transitions between the same two states is deciding. Where an `approved` and a `rejected` transition both join them, no outcome is recorded and the move is still deciding (review G-1)                                                                                                                                                                                                                                                                                                                  |
| Q-3 | May `completed` or `cancelled` sit on a transition into a non-terminal state, and `approved` or `rejected` on one into a terminal or non-terminal state alike?                                                                                                                                                                                                 | **Answered by the owner (PrabhuVijit), 2026-12-25:** yes to all: any outcome may sit on any transition, with no save-time pairing check. Optional, not in this build: a non-blocking editor hint on `approved` into a terminal state with no evidence rule (review S-2)                                                                                                                                                                                                                                                                                                                                     |
| Q-4 | Which existing modules adopt outcomes, and when? T8 is useful only where a workflow declares them                                                                                                                                                                                                                                                              | **Answered by the owner (PrabhuVijit), 2026-12-25:** vendor-approval first (its approve and reject transitions), in its own module PR after T3; other modules opt in when they need it. Not part of this spec's build                                                                                                                                                                                                                                                                                                                                                                                       |
| Q-5 | How do admins get the list in R6: a standing admin list, or a one-time notice at release?                                                                                                                                                                                                                                                                      | **Answered by the owner (PrabhuVijit), 2026-12-25:** a standing filter on the workflow editor's transitions list, plus the tenant-wide list in R6. No one-time notice                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Q-6 | Is this ADR-level?                                                                                                                                                                                                                                                                                                                                             | **Answered by the owner (PrabhuVijit), 2026-12-25:** yes, ADR-level: ADR-002 Amendment 4, drafted in [adr-002-amendment-4-draft](adr-002-amendment-4-draft.md) next to evidence-on-close's Amendment 2 (#1616). A human places it; agents do not edit `docs/decisions/`                                                                                                                                                                                                                                                                                                                                     |
| Q-7 | May a terminal transition labelled `completed` or `cancelled` be service-permitted? The contract's V6 text allows it (it forbids only deciding and unlabelled terminal ones); the engine refuses every terminal one today. Allowing it would let one admin label decide both whether a service may close work and (with Q-1) whether the version check applies | **Answered by the owner (PrabhuVijit), 2026-12-25:** no. No transition into a terminal state is ever service-permitted, whatever its outcome (§C, V5); an outcome never widens what a service may do. The contract's D9 and V6 and ADR-012 Amendment 2 C2 now say so (placed by a human in #1614)                                                                                                                                                                                                                                                                                                           |
| Q-8 | Who is told when R6 clears a flag? The admin who saved sees it; the service's owner learns only from the next 403                                                                                                                                                                                                                                              | **Answered by the owner (PrabhuVijit), 2026-12-25:** the expiry notice's recipients for each service key that holds `transition`, plus the entry in R6's list with when and by whom. Those recipients are the key's creator, and the tenant's current admins only when the creator is no longer an admin (corrected 2026-12-25 in review; the decision is unchanged)                                                                                                                                                                                                                                        |
| Q-9 | The expiry worker skips a key with no recorded creator (`created_by` is null for keys minted before migration 0053) and logs "no one to notify". If R6 reuses that rule as written, such a key's cleared-flag notice is lost without anyone knowing. Should the notice fall back to the tenant's admins, or is the gap accepted?                               | **Owner, 2026-12-26:** fall back to the tenant's current admins for a key with no recorded creator, so no cleared flag goes unannounced; R6's list still shows it either way                                                                                                                                                                                                                                                                                                                                                                                                                                |

## §T Tasks

| id  | task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | phase | status      | depends |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------- | ------- |
| T1  | Owner sign-off on this spec and answers to Q-1 to Q-8 (done 2026-12-25); Q-9 (raised in review 2026-12-26) answered by the owner 2026-12-26; `/spec-review` (done 2026-12-25); ADR-002 Amendment 4 drafted (placing it is a human's step, Q-6)                                                                                                                                                                                                                                                                   | 0     | done        | —       |
| T2  | Outcome column with a check on the five values; the API, canvas save and editor, with 422 on an unknown value; `deciding` on read; audit of outcome changes; locale strings; isolation test (R1, R3, R4). The migration number is taken from `main` at build time (T20's `0191` is the last on this table; other open efforts add migrations). The canvas save's existing `lockWorkflowForServicePermitted` lock also covers outcome edits, so a flag save and an outcome save on one workflow cannot interleave | 1     | in progress | T1      |
| T3  | Record the outcome on the transition event and audit entry; timeline; internal event, `work_item.transitioned` and write-back field; bulk and override classing (R2, R5)                                                                                                                                                                                                                                                                                                                                         | 1     | in progress | T2      |
| T4  | Clear the service flag on a deciding outcome, 422 on a combined save, the notice (Q-8, Q-9); the tenant's list of flagged and cleared transitions; isolation test, a combined-save test and a terminal `completed` test (R6); D9's save check reads `deciding` (R4)                                                                                                                                                                                                                                              | 1     | in progress | T2      |

Phase 1's gate: workflow-engine and API tests, the isolation suite and the admin-ui locale test pass.
Once T3 and T4 are done, the contract's T8 can start.

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
