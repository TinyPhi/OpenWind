# 2026-12-27 — Transition outcomes & T20 remainder (#1592, #1607)

## Summary

Implemented the core backend slice of `transition-outcomes` (#1592, T2 + R4/R5 helpers) and the
T20 remainder (#1607, R17 flagged list & auto-clear on deciding outcome) on
`feat/PLAT-1604-contract-phase2` (`D:/myrepo/openwind-b5-phase2`).

## What landed

- **Migration `0194`:** added `outcome` (CHECK on the five fixed values),
  `service_permitted_cleared_at`, and `service_permitted_cleared_by` to `workflow_transitions`, and
  widened `audit_log_action_check` with `workflow.transition_outcome_updated`. Added
  `service_permitted_cleared_by` to `USER_REFERENCE_COLUMNS_HANDLED` and `eraseUserFromTenant`.
- **Workflow engine:** added `transition-outcome.ts` (`isTransitionDeciding`,
  `classifyStateChangeByTransitions`) + unit tests, updated `service-permitted.ts` with
  `findServicePermittedInvalid` and `SERVICE_PERMITTED_DECIDING` (keeping Q-7 terminal ban),
  updated `workflow-crud.ts` with `outcome`/`deciding`, workflow-row locking across flag+outcome
  saves, auto-clear on deciding outcome, and `listServicePermittedTransitions`.
- **API:** wired `outcome` into `create-transition.ts` and `update-transition.ts` with
  `auditTransitionOutcomeChanges`, added `GET /workflows/service-permitted-transitions`
  (admin-only, tenant-scoped) + unit test, and added real-Postgres isolation test
  `transition-outcomes.isolation.test.ts`.
- **T3 (engine event & override classing):** `commitStateChange` now records `outcome` immutably
  on `workflow_events.metadata` and emits `outcome` on the internal `workflow.transitioned` outbox
  payload; `overrideWorkflowState` classifies moves via `classifyStateChangeByTransitions` (R5).

## Follow-ups

- Wire `outcome` into canvas save & workflow editor UI (T2 UI) and bulk state route (T3 remainder).
- Wire Q-8/Q-9 notification dispatch on auto-clear (reusing `api-key-expiry-worker.ts` recipients).
- Run `pnpm test:isolation` in CI / WSL2 (Windows host).
- `/security-review` before opening PR.
- Keep `#1592`, `#1607`, and `#1599` open until merged.
