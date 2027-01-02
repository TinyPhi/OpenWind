# 2027-01-02: event numbering in commit order (#1604, ES4)

- **Why:** the review of #1827 found that numbering events at fan-out, sorted by `created_at`, can put them in the wrong
  order: `created_at` is the transaction's start time and is equal for all rows of one transaction.
- **What changed:** migration 0203 adds `outbox_events.work_item_sequence` and a `BEFORE INSERT` trigger that takes the
  next number from `work_item_event_sequences`. The counter row stays locked until commit, which gives commit order.
- **Foreign key dropped:** `work_item_event_sequences` no longer references `tenants`, like `outbox_events` and
  `entity_instances`. With it, a business change could fail over its event number. The purge deletes the counters itself.
- **Cost:** a 1,000-item bulk state change took a median of 497 ms without the trigger and 511 ms with it (two runs of 10
  each way, local Postgres 16).
- **Tests:** `apps/worker/tests/isolation/outbox-work-item-sequence.isolation.test.ts`.
- **Next:** #1827 reads the stored number instead of assigning one.
