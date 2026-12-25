# Trust levels on a closed work item

> Every closed work item says how sure we are it is done: self-reported, evidenced or
> source-confirmed.

status: approved
created: 2026-12-24
updated: 2026-12-25
issue: split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish); sign-off #1594

---

## §G Goal

A count of "done" work can be split by how it was confirmed, so a dashboard built on claims looks
different from one built on proof.

| level            | when                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| self-reported    | a person closed it with no evidence                                                                            |
| evidenced        | it closed with the evidence its rule requires ([evidence-on-close](evidence-on-close.md))                      |
| source-confirmed | the source system reported the work on its record done (`sourceDone` on a source update, integration contract) |

"Source-confirmed" says only that the source said so; it does not imply evidence. A work item can be
both evidenced and source-confirmed, and shows both.

## §C Constraints

| constraint | value                                                                                                                                                                               |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| depends on | [evidence-on-close](evidence-on-close.md); the integration contract's source update                                                                                                 |
| contract   | adds optional `sourceDone: true` to a source update and `trustLevel` to a closing event, as an additive change                                                                      |
| ordering   | a `sourceDone` change is a source update, so it needs the `transition` verb and is ordered by revision (ADR-012 Amendment 2 draft, C4): an older revision never sets or clears it   |
| ADR        | not an ADR-002 amendment: it adds no transition rule. No ADR text: the spec is enough (Q-1)                                                                                         |
| non-goals  | a level set on an open work item (a reopened one keeps its stored level, R1); a level set or raised by a person; a level from a source other than the work item's own source system |

## §I Interfaces

| where                                | carries                                                                                   |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| work item                            | its closing level (`self-reported` or `evidenced`), `sourceConfirmed` and `sourceDoneAt`  |
| source update (integration contract) | optional `sourceDone: true \| false`                                                      |
| closing `work_item.transitioned`     | `trustLevel: "self-reported" \| "evidenced"` and `sourceConfirmed: boolean` (Q-3)         |
| list row and closed-work count       | the level, and a count of closed work items split by level over the existing list filters |

## §R Requirements

R1: A closed work item carries its level.
✓ Closed by a person with no evidence: `self-reported`. Closed with the required evidence:
`evidenced`.
✓ A source update with `sourceDone: true` on a closed work item adds `source-confirmed`.
✓ On an open work item it is **remembered**, not lost: the work item stores `sourceDoneAt`, shows "source
reports done" and changes neither its state nor a level. When it closes, it gets `source-confirmed`
as well as its own level.
✓ A later update with `sourceDone: false` while it is open clears `sourceDoneAt`; after it closes,
nothing removes `source-confirmed` (R2).
✓ The level shows on the work item and in its list row, and a count of closed work can be split by
level: for a set of closed work items, the counts of `self-reported`, `evidenced` and
`source-confirmed` match the items' own levels.
✓ A `sourceDone` from a service whose slug is not the work item's source is refused as any such
source update is (ADR-012 Amendment 2 draft, C1) and changes nothing.
✓ A closing `work_item.transitioned` carries `trustLevel` and `sourceConfirmed`.
✓ Closed with evidence on a transition whose rule requires none: `self-reported` (Q-2).
✓ Closed by an automation or by the admin state override: `self-reported` (Q-4).
✓ Reopened by the state override and closed again: keeps its first level; the second close can raise
it (Q-5).
✓ While reopened it keeps its stored level but is not counted in the closed-work count by level, and
its list row shows no level; both come back when it closes again (PR #1616 review G-3).
✓ A `sourceDone: false` after close leaves `source-confirmed` (R2) and appears in the work item's
timeline as "source withdrew done" with its time, so a reader can see the dispute (Q-6).

R2: Levels only go up.
✓ Nothing removes `evidenced` or `source-confirmed` once recorded.

## §V Invariants

- V1: `source-confirmed` comes only from the source system, and never stands in for evidence.
- V2: A level is set by the engine at close or by the source; no user, admin or API call sets it.

## Questions

| id  | question                                                                                                                                         | proposed answer                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-1 | Does this need ADR text?                                                                                                                         | **Decided (owner, 2026-12-25):** No ADR-002 amendment: no transition rule changes. The contract fields are additive under ADR-012 Amendment 2 C6, so the spec alone may do  |
| Q-2 | A closing transition whose rule requires no evidence, closed with evidence given anyway (evidence-on-close Q-5): `evidenced` or `self-reported`? | **Decided (owner, 2026-12-25):** `evidenced` only when the transition's rule requires evidence and it was met, so the level means "the workflow asked for proof and got it" |
| Q-3 | A work item can be both evidenced and source-confirmed. What is the shape of `trustLevel` on the event?                                          | **Decided (owner, 2026-12-25):** `trustLevel: "self-reported" \| "evidenced"` plus `sourceConfirmed: boolean`, rather than a list                                           |
| Q-4 | A close by an automation (`system` actor) or by the admin state override (ADR-002 Amendment 1) into a terminal state: which level?               | **Decided (owner, 2026-12-25):** `self-reported`, since no person gave proof on that call; the override's reason stays in its audit entry                                   |
| Q-5 | A work item reopened by the state override and closed again: does it keep its first level?                                                       | **Decided (owner, 2026-12-25):** Yes (R2: levels only go up), and the second close can raise it                                                                             |
| Q-6 | A source that corrects a mistaken `sourceDone` after close cannot remove `source-confirmed` (PR #1616 review G-4).                               | **Decided (owner, 2026-12-25):** accepted as a residual; the later `sourceDone: false` shows in the timeline                                                                |

## §T Tasks

| id  | task                                                                                   | phase | status | depends               |
| --- | -------------------------------------------------------------------------------------- | ----- | ------ | --------------------- |
| T1  | Owner sign-off (done 2026-12-25, Q-1 to Q-5 decided); `/spec-review` (done 2026-12-25) | 0     | todo   | —                     |
| T2  | Levels on close; `sourceDone`; counts by level (R1, R2)                                | 1     | todo   | T1, evidence-on-close |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
