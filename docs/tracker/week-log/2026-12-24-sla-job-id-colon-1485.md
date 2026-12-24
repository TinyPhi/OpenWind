## 2026-12-24 — SLA breach jobs get a job id BullMQ accepts (#1485)

**Session type:** Code (bug fix)
**Issue:** #1485
**Branch:** `fix/PLAT-1485-sla-job-id-colon`

Found by the #691 vendor-approval walk-through (checklist item 6): the worker log repeated `SLA scheduler tick failed:
Custom Id cannot contain :`, and a `workflow.sla_scheduled` row for a record still in its state stayed undelivered for
over an hour.

### Done

- `apps/worker/src/sla-scheduler.ts`: the job id comes from `slaJobId()`, which returns `sla-{outboxEventId}`. The
  scheduler's header comment says why the id has a dash.
- `apps/worker/src/sla-scheduler.test.ts`: the enqueue test expects the new id, and a new test fails if the id ever
  contains a colon.
- `docs/runbooks/vendor-approval-walkthrough.md`: the job id in checks 7c and 7e is `sla-<id>`.

### Good to know

- **Nothing looks the job up by id.** Cancelling an SLA works by marking the outbox row delivered, so the rename is local
  to the enqueue.
- **ADR-002 still shows the old id** (`jobId = "sla:{outboxEventId}"`, line 337). ADRs are written by humans, so this
  change does not edit it; the ADR needs a one-word correction.
- **The old unit test could not catch this:** it mocks the queue and asserted the colon id. The id rule lives in BullMQ.
- The same colon rule was already known in `alert-scheduler.ts`, which uses a dash.

### Verification

- `pnpm --filter @platform/worker exec vitest run src/sla-scheduler.test.ts`: 16 passed. `tsc --noEmit` and ESLint clean.
