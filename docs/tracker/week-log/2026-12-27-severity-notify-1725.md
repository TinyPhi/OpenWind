# 2026-12-27 — severity notification follow-ups (#1725, #1726)

- #1725: each recipient of `dispatch_severity_notification` runs in a savepoint. A test with a real failing insert fails on the old code.
- #1726: the `notification.outbound_requested` payload carries the rule's `traceparent`; the outbox poller queues the job inside it (`currentTraceparent`, `runWithTraceparent` in `@platform/telemetry`).
