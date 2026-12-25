## 2026-12-26 — connector deliveries are retried for about 25.6 hours, as intended (#1626)

**Session type:** Bug fix
**PR:** the one that closes #1626
**Branch:** `fix/PLAT-1626-connector-outbound-retry-window`

### Done

- `connectorOutboundQueue` made 11 attempts. That is 10 waits, about 12.8 hours, but its comment counted 11 waits,
  about 25.6 hours. It now makes 12 attempts, and the comment matches.
- A new test adds up the waits from the queue's own options with BullMQ's backoff, so the two cannot drift again.

### Good to know

- `enqueueConnectorDelivery` has no caller yet, so no delivery was given up too early.
- The event-subscriptions spec (#1618, not merged yet) says connector outbound makes 11 attempts over about 12.8
  hours. That needs updating once this merges.
