# Trust levels on a closed work item

> Every closed work item says how sure we are it is done: self-reported, evidenced or
> source-confirmed.

status: draft
created: 2026-12-24
updated: 2026-12-24
issue: split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish)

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

| constraint | value                                                                                                          |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| depends on | [evidence-on-close](evidence-on-close.md); the integration contract's source update                            |
| contract   | adds optional `sourceDone: true` to a source update and `trustLevel` to a closing event, as an additive change |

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
level.
✓ A closing `work_item.transitioned` carries `trustLevel`.

R2: Levels only go up.
✓ Nothing removes `evidenced` or `source-confirmed` once recorded.

## §V Invariants

- V1: `source-confirmed` comes only from the source system, and never stands in for evidence.

## §T Tasks

| id  | task                                                    | phase | status | depends               |
| --- | ------------------------------------------------------- | ----- | ------ | --------------------- |
| T1  | Owner sign-off; `/spec-review`                          | 0     | todo   | —                     |
| T2  | Levels on close; `sourceDone`; counts by level (R1, R2) | 1     | todo   | T1, evidence-on-close |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
