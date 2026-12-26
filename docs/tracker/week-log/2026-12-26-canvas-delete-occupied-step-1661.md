# 2026-12-26 — canvas save refuses deleting an occupied step

**Track:** Core / 3A follow-up.
**Issue:** #1661 (follow-up from #1656 / migration 0192).

## Done

- Added `assertStatesNotOccupied` in `packages/workflow-engine/src/workflow-crud.ts` (re-exported from `packages/workflow-engine/src/index.ts`) and reused it in `deleteWorkflowState` so state-occupancy checks have a single source of truth. Query runs inside tenant context with explicit `tenantId` + `workflowId` + `currentState` filters, includes soft-deleted rows (matching `deleteWorkflowState`), and skips querying when no names are passed.
- Guarded `apps/api/src/routes/workflows/canvas.ts` against permanently removing any occupied step name (computed after excluding `existingStates` stored names and `newStates` re-added names). Placed after the SoD `403` gate and before the first DB write so refused saves return `409 WORKFLOW_STATE_IN_USE` with zero mutations or audit writes, while delete+re-add of the same step name continues to work.
- Added Prove-It unit tests in `packages/workflow-engine/src/workflow-crud.test.ts` and `apps/api/src/routes/workflows/canvas.test.ts`.
- Added real-Postgres isolation tests in `apps/api/tests/isolation/canvas.isolation.test.ts` covering open, closed (`closed_at` preserved), soft-deleted, delete+re-add (both terminal and non-terminal), and cross-tenant same-name step cases.
- Added `changelog.d/2026-12-26-canvas-delete-occupied-step.md`.

## Not done

- Real-Postgres isolation tests (`pnpm test:isolation`) must run in CI or WSL2 per Windows guidance.
- No PR opened yet; awaiting explicit user approval before pushing or creating a PR.
