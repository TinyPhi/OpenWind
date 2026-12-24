# Transition outcomes

> A workflow can say what each transition means (approved, returned, rejected, cancelled, completed),
> so reports, events and decision rules can rely on it instead of on state names.

status: draft
created: 2026-12-24
updated: 2026-12-24
issue: split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish)

---

## §G Goal

Today a transition is only a move between two states; nothing says that a move from `legal_review`
to `rejected` is a rejection. Done means a workflow declares an outcome on any transition, and the
platform exposes it everywhere a transition is shown or sent. A **deciding transition** is one whose
outcome is `approved` or `rejected`. The integration contract (R6, R7) and evidence on close build on
that definition.

## §C Constraints

| constraint   | value                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| stack        | workflow engine configuration (seed SQL or the workflow editor); no TypeScript in `modules/` (ADR-004) |
| outcomes     | `approved`, `returned`, `rejected`, `cancelled`, `completed`, or none                                  |
| out of scope | parallel approval (#65); quorum rules; any outcome beyond the five                                     |

## §R Requirements

R1: A transition may declare one outcome.
✓ A workflow saved with an outcome on a transition returns it on read; one with an unknown outcome
returns 422 naming the transition.
✓ A transition with no outcome behaves exactly as today.

R2: The outcome is recorded and shown.
✓ Executing a transition with an outcome records it in the transition's audit entry and shows it in
the timeline.
✓ `work_item.transitioned` (integration contract) carries `outcome` when there is one, and the
write-back fields gain `outcome`.

R3: Deciding transitions are defined in one place.
✓ A transition with outcome `approved` or `rejected` is reported as deciding by the workflow engine's
one function for it, and no other code decides that from state names.

## §V Invariants

- V1: An outcome is configuration, never inferred from a state's name.

## §T Tasks

| id  | task                                                              | phase | status | depends |
| --- | ----------------------------------------------------------------- | ----- | ------ | ------- |
| T1  | Owner sign-off; `/spec-review`                                    | 0     | todo   | —       |
| T2  | Outcome on transitions in the schema, editor and seed format (R1) | 1     | todo   | T1      |
| T3  | Record, show and send the outcome; the deciding function (R2, R3) | 1     | todo   | T2      |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
