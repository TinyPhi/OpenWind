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

- Review on PR #1617 (PrabhuVijit, no blockers):
  - G-1: the manager notification now carries no title until Q-4 is answered;
  - G-2: the owner notification's title matches ADR-025 ticket alerts; a per-workflow opt-out is new Q-9;
  - G-3: how staleness is found is new Q-8 (a `last_activity_at` column and index, an owner call because it
    changes the entity engine's schema), named in T2;
  - S-1: a trivial `summary` change accepted as a residual in the abuse-case table;
  - S-3: Q-1 now points at the working calendar ADR-031 option (b) needs for SLAs.

- Owner sign-off (PrabhuVijit, 2026-12-25): Q-1 to Q-9 answered with the proposed option each time and folded
  into §I, R1, R2, the abuse-case table and §T; T1 done; status `approved`; specs README row updated.
- Second review on PR #1617 (abmish, changes requested), fixed:
  - §I's defaults no longer contradict "absent means never stale": a per-state `staleCheck` switch, off by
    default, and the Q-1 defaults fill a value left out when it is on;
  - owner's decision (2026-12-25): creation, a bulk state change and an admin override each set
    `last_activity_at` and clear the flag (R1, Q-8).
- Merged main; the specs README conflict kept main's rows and this spec's `approved` row.
- Follow-up after PR #1617 merged (round-8 review, G-1): the "half the SLA" default could fall under the
  1-hour minimum. Owner's decision (2026-12-25): a computed default under 1 hour is raised to 1 hour; a new R1
  criterion covers it. Review of PR #1648 (S-1, S-2): the default is worked out from the current SLA at each
  scheduler check, and half the SLA is clock time.
  abmish's optional point on approval: owner's decision (2026-12-26) that a stale item back inside its interval
  after a longer SLA or `staleAfter` is cleared at the next check, with the reason in the timeline.
  abmish's re-review: the tick also reads rows already flagged stale (Q-8, T2), so that flag can clear. A
  shortened SLA can flag many items at once; owner's decision (2026-12-26) that the burst of check-ins is intended.

## Not done

- T2 to T4 (build). No phase or track starts without the owner's go-ahead.
