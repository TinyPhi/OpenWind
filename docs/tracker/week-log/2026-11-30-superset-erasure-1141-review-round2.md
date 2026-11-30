# 2026-11-30 — Superset erasure completion target (#1141): review round 2 on #1182

Answers PrabhuVijit's re-review of head `0e5e4a49` (2026-11-29): one merge blocker, M1-r.

## Done

- **M1-r** A sweep outside `full` mode no longer publishes `(0, [])`. That zeroed every age series and
  resolved `SupersetErasurePending7d`, `SupersetErasurePending25d` and `SupersetErasureUnreconciled` the
  moment a stale Superset self-check (or `SUPERSET_DEPLOYMENT=off`) dropped the mode with erasures open.
  The sweep now leaves the last snapshot alone, still queues nothing, and logs a warning with the
  pending count (debug when nothing is pending).
- The two unit tests that asserted `(0, [])` now assert the snapshot is preserved (for `cache-only`
  and `off`, with entries pending) and that nothing is written or warned when nothing is pending.
- Runbook and CHANGELOG state the behaviour and its limits.

## Not done

- G-N1 to G-N5 and S-N1 to S-N3 are non-blocking in the review; they are tracked in #1195.
- The sweep does not keep monitoring (read-only) outside `full` mode. The review allowed either
  option; this is the smaller change. Outside `full` mode the snapshot expires after 15 minutes and the
  gauges hold their last values: a firing alert keeps firing, an erasure below the threshold stops
  ageing toward it, and a worker restart starts with no series. S-N1 (alert on a stale snapshot) in
  #1195 is the signal for that.

## Verification

- Worker unit tests, typecheck and lint for `@platform/worker`; see the PR for the full exit condition.
