# 2026-12-26 — rule notifications: working link, no lost handoffs (#1664)

**Track:** none (bug fix).

## Done

- `dispatch_severity_notification` and `resolve_oncall` build the link with a new `buildRecordLink` in the
  automation engine. It follows the same slug rule as the worker's and the admin UI's.
- The three actions that queue `notify-outbound` jobs pass the documented retry policy (3 attempts, exponential
  backoff from 1 s). A `Queue` opened in the engine does not get the worker's `defaultJobOptions`.
- The outbound worker tells "already sent" from "not saved yet" and fails the job in the second case, so it is
  tried again. That includes a row that is committed between the worker's claim and its check (found in review). If the row never appears (the rule was rolled back), the last failure is logged and no
  `system.error` is raised.

## Not done

- The job is still added inside the rule's transaction, so a rule that takes longer than about 3 s to commit can
  still lose its notification. Queuing it after the commit would remove the race itself, but it changes how all
  actions run: #1695.
- The slug rule now lives in three places. A shared helper would need a package that all three may import.
- Links already saved as `/tickets/<id>` are not rewritten.
