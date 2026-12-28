# 2026-12-27 — refused step deletes name the steps, and the delete race is closed (#1694)

- `WORKFLOW_STATE_IN_USE` carries the occupied steps and their counts, and the API message lists them.
- Every write of an item into a step takes a key-share lock on the step (`lockStateForEntry`); both delete
  paths lock the step `FOR UPDATE` before counting. A recheck after the delete would not have closed the
  race, because an uncommitted move is invisible to it.
- A transition may still point at a step that was never declared, as before. A move is refused only when
  the step is gone and no transition names it.
- Tests: `state-delete-race.isolation.test.ts` covers both orders and an ordinary step edit during a move.
- From the security review: the direct state set, bulk create and child ticket writes take the lock too; a
  step rename takes the same locks as a delete; adding or editing a transition takes the workflow lock, so
  a delete cannot miss it.
- Not covered: a transaction that moves several items into different steps while a canvas save deletes
  both can be aborted by Postgres as a deadlock. Nothing is corrupted, and the request can be retried.
