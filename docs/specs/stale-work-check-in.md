# Stale work: check-in and escalation

> Work not updated within its state's interval is shown as stale, its owner is asked "still on
> track?", and with no answer the manager is told.

status: approved
created: 2026-12-24
updated: 2026-12-26
issue: split out of #1472 in review (PR #1484); sign-off tracked in #1595 (owner of the spec: PrabhuVijit; reviewer: abmish)

---

## §G Goal

Monitoring fails quietly when work goes un-updated and still looks on track. Done means stale work is
always shown as stale, its owner is nudged, and a manager hears about it, for any workflow.

## §C Constraints

| constraint       | value                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| scheduling       | the existing scheduler (3F)                                                                                                                                                                                                                                                                                                   |
| notifications    | the existing notification path (in-app, plus email and WhatsApp under ADR-025), with its existing redaction of `pii`/`financial` fields                                                                                                                                                                                       |
| managers         | the org directory's reporting line; the workflow's owner where none is recorded                                                                                                                                                                                                                                               |
| answers          | **in the app only**, from a signed-in session: on the work item, or from the in-app notification                                                                                                                                                                                                                              |
| out of scope     | answering from a link in an email, WhatsApp or SMS message. It needs its own design and a `/security-review` before anything is built. **No text for it goes in this spec until both are done**; until then no requirement here may be read as allowing it. Email and WhatsApp notifications only point to the work item (R2) |
| config           | per state: an update interval and a check-in wait; workflow configuration                                                                                                                                                                                                                                                     |
| tenant isolation | ADR-001: every read, flag, notification and event is scoped to the work item's tenant; a manager or owner outside that tenant is never notified                                                                                                                                                                               |

## §I Interfaces

| interface            | carries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| state config         | per state: a `staleCheck` switch, off by default, and `staleAfter` (update interval) and `checkInWait`, both durations. With the switch off the state never goes stale. With it on, a value left out takes its default (Q-1): `staleAfter` is half the state's SLA, or 2 working days without one; `checkInWait` is 1 working day. A value given is at least 1 hour; a shorter one is refused when the workflow is saved (Q-5). A default that works out under 1 hour (half of a short SLA) is raised to 1 hour, so saving never fails because of the SLA (owner's decision, 2026-12-25). A default is worked out from the state's current SLA each time the scheduler checks, so a changed SLA takes effect at once. Half the SLA is in clock time, as the SLA itself is; only the 2- and 1-working-day defaults count working days. A working day is Monday to Friday in the tenant's timezone, with no holiday calendar. Per workflow: whether titles are kept out of email and WhatsApp (Q-9), off by default |
| stale flag           | on the work item: `staleSince` (or none), returned on read and in lists, and usable as a filter and in counts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| check-in answer      | `on_track`, `blocked` or `need_more_time`, with an optional note ≤ 1000; given by the work item's owner in the app; recorded in the timeline with who and when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `work_item.stale`    | `workItemId`, `workflowId`, `state`, `staleSince`; no owner, manager, answer or note (the subscriber reads the work item if it is allowed to)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| owner notification   | in-app: the question and the three answers. Email and WhatsApp: the work item's title and a link to it, which opens only behind the normal sign-in and carries no token or answer. Sending the title matches ADR-025 ticket alerts, whose payload already carries `title`; a workflow can keep its titles off external channels (Q-9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| manager notification | the work item's id, workflow and that it has been stale since `staleSince` with no answer, and a link to it; the title only if the manager can already read the work item, and no access is granted (Q-4). The link opens only behind the normal sign-in and carries no token                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

The **owner** of a work item is its assignee (owner's decision, 2026-12-25, Q-7). A **stale period** runs from `staleSince` until the flag
is cleared.

## §R Requirements

R1: Stale work is shown as stale.
✓ A work item with no transition, comment or source update for longer than its state's interval
shows as stale in every list, on the work item and in every count, never as on track.
✓ It is cleared by a transition, a comment, a check-in answer of on track, or a source update that **changes the
copied `summary`**. A source update that is not applied, or that is applied with an identical summary,
does not count, so a product that syncs every minute cannot keep untouched work "on track". Only a
person's comment counts; a system or automation comment never does, and a service's comment counts
only if it changes `summary`, like a source update (Q-3).
✓ A work item in a terminal state, or in a state with `staleCheck` off, is never stale; a transition into
one clears the flag.
✓ With `staleCheck` on and a state SLA of 1 hour, the state's interval is 1 hour, not 30 minutes; a
saved value under 1 hour is refused.
✓ Changing a state's SLA from 8 hours to 4 hours changes its default interval from 4 hours to 2 hours
at the next check, with no save of the workflow.
✓ A stale work item whose time since its last activity is inside its state's interval after a change
(a longer SLA, or a longer `staleAfter`) is cleared at the next check, with the reason in the
timeline; no check-in or escalation is sent for that period after it clears (owner's decision,
2026-12-26).
✓ Creating a work item, and moving it by a bulk state change or an admin override, each start the
interval and clear the flag, as a transition does, so a work item never shows as stale the moment it
arrives in a state (owner's decision, 2026-12-25).
✓ The integration contract's subscribers receive `work_item.stale` once per stale period, with only
the §I fields.

R2: The owner is checked in on, then the manager is told.
✓ When work goes stale, its owner is asked "still on track?" with one-tap answers (on track, blocked,
need more time), once per stale period. The answers are given **in the app only**: on the work item
and from the in-app notification, both behind the normal sign-in. An email or WhatsApp notification
only links to the work item and carries no answer. On track clears the flag and restarts the
interval; the others are recorded in the timeline and keep the flag.
✓ Only the work item's current owner can answer; anyone else gets 403 (or 404 without read access to
the work item), and an answer to a stale period that has ended, or given after the work item was
reassigned, is refused with 409 and changes nothing.
✓ With no answer within the state's check-in wait, the owner's manager is notified, once per stale
period; with no manager on record, or a manager who is the owner, inactive or not a member of the work
item's tenant, the workflow's owner is. An answer of blocked or need more time escalates on the same wait, and the manager is shown it; only
on track stops the escalation (Q-6).
✓ After 3 on-track answers in a row with no other activity, the manager is told anyway (Q-2).
✓ A work item with no owner skips the check-in and its workflow's owner is notified at once.

R3: Tenant isolation.
✓ A user in tenant B never sees tenant A's stale flags, counts, check-ins or notifications, and a
manager recorded in the org directory who is not a member of the work item's tenant is never
notified (isolation tests).

## §V Invariants

- V1: A check-in is answered only from a signed-in in-app session, by the work item's current owner;
  no notification sent outside the app carries a way to answer.
- V2: A work item is never shown as on track while its stale flag is set.
- V3: Each stale period sends at most one check-in, one escalation and one `work_item.stale`.
- V4: A notification, flag or event never crosses the work item's tenant.

## §STRIDE Abuse cases

| threat                 | abuse case                                                                                | blocked by                                                                                                                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| spoofing               | someone other than the owner answers "on track" to stop the manager hearing               | only the current owner can answer, in a signed-in session (R2, V1)                                                                                                                                            |
| spoofing               | a forwarded or intercepted email or WhatsApp message is used to answer                    | those messages carry no answer and no token; the link needs sign-in (§C, R2, V1)                                                                                                                              |
| tampering              | a product syncing every minute keeps untouched work looking fresh                         | only a source update that changes `summary` counts (R1)                                                                                                                                                       |
| tampering              | a product changes `summary` trivially on each sync (a timestamp) to keep work fresh       | **accepted residual**: the service is installed by the tenant's admin, every applied update is in the timeline, and its comments count only under the same rule (R1, Q-3)                                     |
| tampering              | an automation or service comment keeps work looking fresh                                 | only a person's comment counts; a service's only if it changes `summary` (R1, Q-3)                                                                                                                            |
| tampering              | the owner taps "on track" every period so the manager never hears                         | after 3 on-track answers in a row with no other activity the manager is told anyway; each answer stays in the timeline (R2, Q-2)                                                                              |
| tampering              | an answer for an old period, or after reassignment, clears the new owner's flag           | answers bind to the period and the owner; otherwise 409 (R2)                                                                                                                                                  |
| repudiation            | the owner denies answering, or the manager denies being told                              | the answer and the escalation are in the timeline with who and when (§I, R2)                                                                                                                                  |
| information disclosure | a manager in another tenant, from a stale org-directory record, is told about a work item | manager notified only if a member of the work item's tenant; otherwise the workflow's owner (R2, R3)                                                                                                          |
| information disclosure | the escalation tells a manager about work they cannot otherwise read                      | no title in the manager notification (§I); no title unless they can already read it, and no access granted (§I, Q-4)                                                                                          |
| information disclosure | the email or WhatsApp body leaks a sensitive field to a third-party channel               | title and link only, as ADR-025 alerts do; the existing `pii`/`financial` redaction (§C, §I). A free-text title can still hold personal data: a per-workflow opt-out keeps titles off external channels (Q-9) |
| information disclosure | `work_item.stale` tells a subscriber who the owner or manager is                          | the event carries no person (§I)                                                                                                                                                                              |
| denial of service      | a very short interval floods owners and managers with notifications                       | one check-in and one escalation per period (V3); a minimum of 1 hour for both values (§I, Q-5)                                                                                                                |
| elevation of privilege | a check-in answer or escalation is used to change the state or reach other work items     | an answer changes only the stale flag and the timeline; it is not a transition (R2)                                                                                                                           |

## Questions

| id  | question                                                                                                                      | answer                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-1 | Default interval and check-in wait per state?                                                                                 | **Answered by the owner (PrabhuVijit), 2026-12-25:** the interval is half the state's SLA, or 2 working days without one; the check-in wait is 1 working day. Working days are Monday to Friday in the tenant's timezone, with no holiday calendar                                                                                                                                                                                      |
| Q-2 | Can an owner keep answering "on track" forever without the manager hearing?                                                   | **Answered by the owner (PrabhuVijit), 2026-12-25:** after 3 on-track answers in a row with no other activity, the manager is told anyway                                                                                                                                                                                                                                                                                               |
| Q-3 | Which comments clear the flag: any comment, or only a person's? A system, automation or service comment could keep work fresh | **Answered by the owner (PrabhuVijit), 2026-12-25:** only a person's comment clears the flag. System and automation comments never count; a service's comment counts only if it changes `summary`, like a source update                                                                                                                                                                                                                 |
| Q-4 | Does a manager who cannot read the work item get its title, and access to it?                                                 | **Answered by the owner (PrabhuVijit), 2026-12-25:** no access is granted. The manager is told the work item's id, its workflow and how long it has been stale; the title only if they can already read it                                                                                                                                                                                                                              |
| Q-5 | Minimum interval and check-in wait?                                                                                           | **Answered by the owner (PrabhuVijit), 2026-12-25:** 1 hour for both the interval and the check-in wait; a shorter value is refused when the workflow is saved. A computed default under 1 hour is raised to 1 hour (owner, 2026-12-25, after the PR #1617 review)                                                                                                                                                                      |
| Q-6 | Does stale work answered blocked or need more time escalate on the same wait?                                                 | **Answered by the owner (PrabhuVijit), 2026-12-25:** yes, on the same wait. Only on track stops the escalation; blocked and need more time are shown to the manager in the escalation                                                                                                                                                                                                                                                   |
| Q-7 | Who is a work item's owner?                                                                                                   | **Answered by the owner (PrabhuVijit), 2026-12-25:** its assignee. With no assignee, the check-in is skipped and the workflow's owner is told at once (R2)                                                                                                                                                                                                                                                                              |
| Q-8 | How is staleness found, without scanning every work item on each tick?                                                        | **Answered by the owner (PrabhuVijit), 2026-12-25:** a `last_activity_at` on the work item, set in the same write as each activity R1 counts (creation, a transition including a bulk state change or an admin override, a counting comment, an applied source update that changes `summary`, an on-track answer), with an index on (tenant, state, `last_activity_at`); the scheduler tick reads only rows past their state's interval |
| Q-9 | Can a workflow keep its work items' titles out of email and WhatsApp?                                                         | **Answered by the owner (PrabhuVijit), 2026-12-25:** yes, a per-workflow setting, off by default; with it on, email and WhatsApp notifications carry only the link                                                                                                                                                                                                                                                                      |

## §T Tasks

| id  | task                                                                                                                                             | phase | status | depends |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ------ | ------- |
| T1  | Owner sign-off (PrabhuVijit, 2026-12-25); `/spec-review`; Q-1 to Q-9 answered                                                                    | 0     | done   | —       |
| T2  | Interval per state, `last_activity_at` and its index (Q-8), stale flag in lists and counts, terminal states (R1)                                 | 1     | todo   | T1      |
| T3  | Check-in, who may answer, escalation to the manager, the title opt-out (Q-9), event (R1, R2)                                                     | 1     | todo   | T2      |
| T4  | Isolation tests: flags, counts, check-ins, notifications and the cross-tenant manager (R3); a manager without read access is told no title (Q-4) | 1     | todo   | T3      |

Answering from an email, WhatsApp or SMS link is not a task here; see §C.

## §B Bugs / Backprop Log

| id  | what failed | root cause | promoted to §V? |
| --- | ----------- | ---------- | --------------- |
