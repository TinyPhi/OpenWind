# 2026-12-08 — Switching a workflow back on needs a path to a final step (#1249)

ADR-002 WE-07: nothing stopped a workflow whose steps never reach a final step, so records could be started that could never finish. The owner chose to check only when a switched-off workflow is switched back on, not on every edit or every record.

## Done

- **`packages/workflow-engine/src/graph.ts`:** `hasReachableTerminal`, a small pure breadth-first search over the workflow's step names and transitions.
- **`updateWorkflow`:** when `isActive` goes from off to on, it loads that workflow's steps and transitions (both filtered by tenant) and refuses with the new `WORKFLOW_NO_TERMINAL_PATH` unless a final step is reachable from the starting step. It uses the starting step named in the same update when there is one. Switching a workflow off, or setting `isActive: true` on one that is already on, never runs the check and costs no extra query.
- **`apps/api` `handle-workflow-error.ts`:** the code maps to a 422 with a plain explanation ("its records could never finish; add the missing steps or transitions before switching it back on").

## Tests

- Eight unit tests for the graph (chain, loop with no exit, an unreachable final step, no transitions, one good branch among bad ones, direction, a transition to an unknown name plus a self-loop, a final starting step); five for `updateWorkflow` (refused, allowed, switching off, already on, a starting step changed in the same update); one for the HTTP mapping.
- A real-database file of five tests: switching off is never checked; a looping workflow is refused and stays off; another tenant's workflow with the same step names does not satisfy it; it switches on once a transition reaches the final step; an already-active workflow is not checked.
- With the check disabled, exactly the two refusal tests fail and the other three pass; the file was restored byte-identical from a backup.
- workflow-engine 143, API unit 1582 and the four existing isolation files that touch workflows (52 tests) pass. `tsc --noEmit` and ESLint (zero warnings) are clean in both packages.

## Left alone

- New workflows are created active, so this check does not fire for them. The options were to also check the first record in a workflow, or to make new workflows drafts until activated; the owner chose the cheaper, narrower check and can revisit.
- The global `error-handler.ts` is not changed: the nearest equivalent code, `WORKFLOW_INITIAL_STATE_INVALID`, is also mapped only in the route's own handler.
- Workflows created by seed SQL bypass the engine and are not checked.
