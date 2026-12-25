# 2026-12-25 — integration contract T20: `servicePermitted` on transitions

**Track:** 3A (integration layer).
**Issue:** #1505 (integration contract T20, D9 / R17 / V6). Plan: [integration-contract-t20-tasks](../../specs/integration-contract-t20-tasks.md).

## Done

- Migration `0191` (after #1555's `0190`) adds `workflow_transitions.service_permitted` (boolean, not null, default false) and
  adds `workflow.transition_service_permitted_updated` to the audit action check.
- The workflow engine refuses a `service:<id>` actor on an unflagged transition with
  `TRANSITION_FORBIDDEN` before any write. People, including people on a partner key, are unaffected.
- A transition into a terminal state can never be flagged. Transition create and update, marking a state
  terminal, and the canvas save return `422 SERVICE_PERMITTED_TERMINAL` naming each offending transition.
  The canvas save keeps the stored flag when a client leaves the field out, so an older client cannot
  clear it.
- Review on PR #1567 (abmish): adding a final step that a flagged transition already leads into is refused too (a
  transition may name a state before it exists); the engine refuses a service on any transition into a final step
  at run time; the canvas save locks the workflow row before reading it.
- Flag changes are audited, and the flag is in the transition snapshot of the workflow audit history.
- The service-key `transition` gate from #1524 is lifted: mint, rotate and emergency rotate accept
  `entity:ticket:transition`, and the third-party transitions route no longer refuses every service.
- Owner decisions (2026-12-25): the pack lint refuses any pack SQL that names `service_permitted`, and
  the admin switch ships in this change. The switch is in the transition add and edit dialogs of
  `pages/workflows/detail.tsx`, off by default and disabled for a final step; strings in all 11 locales.
- Docs: `third-party-api-design.md`, the service keys runbook, the contract's §T row and the tracker's 3A row.
- Review follow-ups: renaming a final step onto a name a flagged transition already leads into is refused,
  and the V6 workflow lock is `FOR NO KEY UPDATE`, so new `workflow_events` rows are not held back. A
  service's `transition.executed` audit row is written as the service (#1555); the isolation test checks it.

## Not done

- The isolation test (`service-permitted-transitions.isolation.test.ts`) needs Postgres and runs in CI;
  local credentials fail on Windows.
- Until transition-outcomes lands, an admin can flag a non-terminal transition that is in fact an
  approval; the reviewer accepted that risk on PR #1484.
