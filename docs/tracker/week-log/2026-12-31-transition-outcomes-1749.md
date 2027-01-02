# Week log — 2026-12-31 — Transition outcomes follow-ups (#1749)

Branch: `feat/PLAT-1749-outcomes-followups`

## Done

- **Outcome UI & canvas save (T2):**
  - Updated `apps/api/src/routes/workflows/canvas.ts` (`CanvasTransitionSchema` + handler) to accept optional `outcome`, enforce R6 (`422 SERVICE_PERMITTED_DECIDING` on combined saves, auto-clear `servicePermitted` with `servicePermittedClearedAt`/`servicePermittedClearedBy` when a deciding outcome is saved on an already-flagged transition), and audit outcome changes.
  - Updated `apps/admin-ui/src/components/workflow-canvas.tsx`, `apps/admin-ui/src/pages/workflows/detail.tsx`, and all 11 locale files (`apps/admin-ui/src/locales/*/common.json`) to show and set transition outcomes.
- **Bulk state R5 classing (T3 remainder):**
  - Updated `bulkSetState` in `packages/entity-engine/src/engine.ts` with an optional `StateChangeClassifier` callback (batch-loading `workflowStates.isTerminal` and `workflowTransitions.outcome`) and wired `classifyStateChangeByTransitions` in `apps/api/src/routes/entities/bulk-set-state.ts`.
- **Q-8/Q-9 cleared-flag notice (T4 remainder):**
  - Added `apps/api/src/lib/service-permitted-clear-notice.ts` and wired it into `update-transition.ts` and `canvas.ts` so active service keys holding `entity:ticket:transition` notify their creator (if still admin) or current tenant admins (`Q-8` / `Q-9` fallback for `created_by = null`).
- **Tests & spec:**
  - Added unit tests (`canvas.test.ts`, `bulk-set-state.test.ts`, `service-permitted-clear-notice.test.ts`, `workflow-canvas.test.tsx`) and isolation test coverage in `apps/api/tests/isolation/transition-outcomes.isolation.test.ts`.
  - Updated `T2`–`T4` status to `done` in `docs/specs/transition-outcomes.md`.
