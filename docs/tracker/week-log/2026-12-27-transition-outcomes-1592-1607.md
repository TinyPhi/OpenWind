# 2026-12-27 — Transition outcomes & T20 remainder (#1592, #1607)

## Summary

Implemented the core backend slice of `transition-outcomes` (#1592, T2 + R4/R5 helpers) and the
T20 remainder (#1607, R17 flagged list & auto-clear on deciding outcome) on
`feat/PLAT-1604-contract-phase2` (`D:/myrepo/openwind-b5-phase2`).

## What landed

- **Migration `0196`** (renumbered after merging `origin/main`, which already has `0193`–`0195` including T21 from `#1697`): added `outcome` (CHECK on the five fixed values),
  `service_permitted_cleared_at`, and `service_permitted_cleared_by` to `workflow_transitions`, and
  widened `audit_log_action_check` preserving `pack.owner_reassigned`, `data_register.entry_written`,
  and `data_register.entry_retired`, adding `workflow.transition_outcome_updated`. Added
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
- **Review fixes (after `abmish` & `PrabhuVijit` review):**
  - Dropped duplicate T21 implementation (merged in `#1697`).
  - Canvas save (`canvas.ts`) now checks `findServicePermittedInvalid` with each transition's stored
    `outcome` and throws `422 SERVICE_PERMITTED_DECIDING` for deciding non-terminal transitions.
  - `commitStateChange` strips caller-supplied `outcome` and `deciding` from `request.metadata` so
    callers cannot spoof outcomes on immutable events (R2, V3).
  - `getAvailableTransitions` omits `servicePermittedClearedAt` and `servicePermittedClearedBy` so
    non-admin callers never see an admin's user id.

## Follow-ups

- Wire `outcome` into canvas save & workflow editor UI (T2 UI) and bulk state route (T3 remainder).
- Wire Q-8/Q-9 notification dispatch on auto-clear (reusing `api-key-expiry-worker.ts` recipients).
- Run `pnpm test:isolation` in CI / WSL2 (Windows host).
- `/security-review` before opening PR.
- Keep `#1592`, `#1607`, and `#1599` open until merged.
