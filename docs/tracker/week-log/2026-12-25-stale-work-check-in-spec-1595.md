# 2026-12-25 — stale-work-check-in spec readied for sign-off

**Track:** none (integration contract split-out, #1505 B4).
**Issue:** #1595. Spec: [stale-work-check-in](../../specs/stale-work-check-in.md).

## Done

- §C now says answers come from inside the app only. Answering from an email, WhatsApp or SMS link
  needs its own design and a `/security-review` before anything is built, and no text for it goes in
  the spec until both are done.
- `/spec-review` (low-to-medium effort, docs only). Blockers fixed in the spec:
  - no §I: added the state config, the stale flag, the check-in answer, the `work_item.stale` payload
    (no person in it) and what each notification carries;
  - no §V or §STRIDE: added four invariants and an abuse-case table;
  - who may answer was unstated: only the current owner, in a signed-in session; an answer to an
    ended period or after reassignment is refused;
  - tenant isolation: a manager outside the work item's tenant is never notified, and a new R3 with
    isolation tests (T4);
  - terminal states and states with no interval never go stale; a work item with no owner goes
    straight to the workflow's owner;
  - at most one check-in, one escalation and one event per stale period.
- Owner questions added, not decided: Q-2 repeated "on track" answers, Q-3 which comments count, Q-4
  what a manager without access is told, Q-5 minimum interval, Q-6 whether blocked escalates; Q-1
  now names the working-day calendar.

- Owner decision (2026-12-25), recorded as answered Q-7: a work item's owner is its assignee; with no
  assignee the check-in is skipped and the workflow's owner is told at once.

## Not done

- Owner sign-off and answers to Q-1 to Q-6 (T1). Status stays `draft`.
