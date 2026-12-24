# Stale work: check-in and escalation

> Work not updated within its state's interval is shown as stale, its owner is asked "still on
> track?", and with no answer the manager is told.

status: draft
created: 2026-12-24
updated: 2026-12-24
issue: split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish)

---

## §G Goal

Monitoring fails quietly when work goes un-updated and still looks on track. Done means stale work is
always shown as stale, its owner is nudged, and a manager hears about it, for any workflow.

## §C Constraints

| constraint   | value                                                                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| scheduling   | the existing scheduler (3F)                                                                                                                                                                   |
| managers     | the org directory's reporting line; the workflow's owner where none is recorded                                                                                                               |
| out of scope | answering from a link in an email, WhatsApp or SMS message. That needs its own security design (a signed, single-use, expiring link) and a `/security-review` before it is added to this spec |
| config       | per state: an update interval and a check-in wait; workflow configuration                                                                                                                     |

## §R Requirements

R1: Stale work is shown as stale.
✓ A work item with no transition, comment or source update for longer than its state's interval
shows as stale in every list, on the work item and in every count, never as on track.
✓ It is cleared by a transition, a comment, a check-in answer, or a source update that **changes the
copied `summary`**. A source update that is not applied, or that is applied with an identical summary,
does not count, so a product that syncs every minute cannot keep untouched work "on track".
✓ The integration contract's subscribers receive `work_item.stale` once per stale period.

R2: The owner is checked in on, then the manager is told.
✓ When work goes stale, its owner is asked "still on track?" with one-tap answers (on track, blocked,
need more time). The answers are given **in the app only**: on the work item and from the in-app
notification, both behind the normal sign-in. An email or WhatsApp notification only links to the
work item and carries no answer. On track clears the flag and restarts the interval; the others are recorded in the
timeline and keep the flag.
✓ With no answer within the state's check-in wait, the owner's manager is notified; with no manager
on record, the workflow's owner is.

## Questions

| id  | question                                      | proposed answer                                                                             |
| --- | --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Q-1 | Default interval and check-in wait per state? | Interval: half the state's SLA, or 2 working days without one. Check-in wait: 1 working day |

## §T Tasks

| id  | task                                                    | phase | status | depends |
| --- | ------------------------------------------------------- | ----- | ------ | ------- |
| T1  | Owner sign-off; `/spec-review`                          | 0     | todo   | —       |
| T2  | Interval per state, stale flag in lists and counts (R1) | 1     | todo   | T1      |
| T3  | Check-in, escalation to the manager, event (R1, R2)     | 1     | todo   | T2      |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
