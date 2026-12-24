# SLA warning point

> An SLA can warn before it is breached, not only when it is.

status: draft
created: 2026-12-24
updated: 2026-12-24
issue: split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish)

---

## §G Goal

Today the workflow engine emits `workflow.sla_breached` and nothing before it. Done means a workflow's
SLA can set a warning point before its due time, and the engine emits a warning there, for any
workflow.

## §C Constraints

| constraint | value                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------- |
| engine     | the workflow engine's SLA scheduling (ADR-002); likely an ADR-002 amendment, written by a human |
| outbox     | a new event type must be added to the outbox poller's allowlist, or it is silently dropped      |

## §R Requirements

R1: A warning point is configuration.
✓ An SLA saved with a warning point (a duration before the due time) returns it on read; one at or
after the due time returns 422.

R2: The engine warns once.
✓ A work item still in the state at the warning point emits one warning event; one that leaves the
state before then emits none.
✓ Editing an SLA's hours or its warning point reschedules the unsent warnings of open work items to
the new point. A warning already sent is not sent again. If the new point has already passed and no
warning was sent, it is sent at once.
✓ The integration contract's subscribers receive `work_item.sla_warning` with the due time and the
time left.

## §T Tasks

| id  | task                                                    | phase | status | depends |
| --- | ------------------------------------------------------- | ----- | ------ | ------- |
| T1  | Owner sign-off; `/spec-review`; any ADR text by a human | 0     | todo   | —       |
| T2  | Warning point on SLAs; event; outbox allowlist (R1, R2) | 1     | todo   | T1      |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
