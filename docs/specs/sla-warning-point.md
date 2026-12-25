# SLA warning point

> An SLA can warn before it is breached, not only when it is.

status: approved
created: 2026-12-24
updated: 2026-12-25
issue: split out of #1472 in review (PR #1484) (owner of the spec: PrabhuVijit; reviewer: abmish); sign-off #1596
adr: [ADR-002 Amendment 3](../decisions/ADR-002-workflow-engine.md#amendment-3-2026-12-25-an-sla-warning-point) (Proposed, placed 2026-12-25)

---

## §G Goal

Today the workflow engine emits `workflow.sla_breached` and nothing before it. Done means a workflow's
SLA can set a warning point before its due time, and the engine emits a warning there, for any
workflow.

## §C Constraints

| constraint | value                                                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| engine     | the workflow engine's SLA scheduling (ADR-002 "SLA timer management"); drafted as ADR-002 Amendment 3                                                                                          |
| SLA today  | an SLA is a state's `sla_hours` (`workflow_states`), counted from entry into the state. A later edit to `sla_hours` changes only later entries: nothing reschedules a breach already scheduled |
| outbox     | a new event type must be added to the outbox poller's allowlist, or it is silently dropped                                                                                                     |
| non-goals  | more than one warning per state entry; a warning on the work item's due date (that is not the SLA); changing breach behaviour (Q-1)                                                            |

## §I Interfaces

| where                | carries                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| workflow state       | an optional warning point, a whole percentage of `sla_hours` from 1 to 99, beside `sla_hours` (Q-2) |
| engine outbox event  | `workflow.sla_warning`: instance, state, due time, time left                                        |
| integration contract | `work_item.sla_warning`: the due time and the time left                                             |

## §R Requirements

R1: A warning point is configuration.
✓ A state saved with `sla_hours` and a warning point (a whole percentage of `sla_hours` elapsed, 1 to 99) returns it on read; 0, 100 or more, a fraction, or a point on a state with no `sla_hours` returns 422.
✓ The warning fires at entry time + `sla_hours` × percentage / 100.

R2: The engine warns once.
✓ A work item still in the state at the warning point emits one warning event; one that leaves the
state before then emits none.
✓ Leaving the state cancels a pending warning by the same path as the breach timer, including the
admin state override (ADR-002 Amendment 1).
✓ A warning already sent is not sent again for the same state entry.
✓ An edit to `sla_hours` or the warning point changes only later entries into the state; a work item
already in it keeps the warning time set on its entry, as its breach does (Q-1).
✓ A warning whose job fires late is skipped if its breach time has passed; otherwise it follows the
breach rule (fire within 48 h, dead-letter older) (Q-3).
✓ `workflow.sla_warning` is an automation trigger, so it is on the outbox allowlist; notifications
are sent through tenant rules, not a fixed send (Q-4).
✓ The integration contract's subscribers receive `work_item.sla_warning` with the due time and the
time left.

## §V Invariants

- V1: At most one warning per state entry, and none after the work item leaves the state.
- V2: The warning event is on the outbox poller's allowlist (or the SLA worker's own query), so it is
  never claimed and dropped by another consumer.

## Questions

| id  | question                                                                                                                                                                        | proposed answer                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Q-1 | The draft said an edit reschedules unsent warnings of open work items. Breaches are not rescheduled today (§C). Should warnings follow breaches, or should both be rescheduled? | **Decided (owner, 2026-12-25):** Follow breaches: a warning is fixed at entry, an edit applies to later entries. Rescheduling both is a larger change to ADR-002 and its own decision                                                            |
| Q-2 | What unit is the warning point?                                                                                                                                                 | **Decided (owner, 2026-12-25):** A whole percentage of `sla_hours` elapsed, 1 to 99 (for example 80 = warn at 80 % of the SLA). Chosen over minutes before the due time                                                                          |
| Q-3 | After downtime, a warning job fires late. ADR-002 recovery fires breaches within 48 h and dead-letters older ones. For a warning?                                               | **Decided (owner, 2026-12-25):** Skip a warning whose breach time has passed (the breach says more); otherwise follow the breach rule                                                                                                            |
| Q-4 | Is `workflow.sla_warning` an automation trigger (so a tenant rule can notify or escalate on it), and does the notification poller send it?                                      | **Decided (owner, 2026-12-25):** Yes to the trigger, which also puts it on the outbox allowlist; notifications through a rule, not a fixed send                                                                                                  |
| Q-5 | Is this ADR-level?                                                                                                                                                              | **Decided (owner, 2026-12-25):** Yes, ADR-level. it adds a timer and an event to ADR-002's SLA design. Placed as [ADR-002 Amendment 3](../decisions/ADR-002-workflow-engine.md#amendment-3-2026-12-25-an-sla-warning-point), Proposed 2026-12-25 |

## §T Tasks

| id  | task                                                                                                                              | phase | status | depends |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ------- |
| T1  | Owner sign-off (done 2026-12-25, Q-1 to Q-5 decided); `/spec-review` (done 2026-12-25); a human places ADR-002 Amendment 3 (open) | 0     | todo   | —       |
| T2  | Warning point on SLAs; event; outbox allowlist (R1, R2)                                                                           | 1     | todo   | T1      |

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
