# 2027-01-02 — Event Emission & Per-Item Sequence (#1604, Contract T7)

- **Branch / Issue:** `feat/PLAT-1604-event-emission` (Refs #1604)
- **What changed:**
  - Added strict contract envelope and per-`eventType` Zod schemas (`EventSubscriptionDataSchema`, `validateEventSubscriptionData`) in `packages/connector-sdk/src/outbound-envelope.ts` enforcing `integration-contract.md` §I and R4 (no domain fields, no raw internal user IDs), with contract tests.
  - Added `apps/worker/src/event-subscription-fanout.ts` with tenant-scoped idempotent fan-out (`fanOutOutboxEvent`) reading commit-order `outbox_events.work_item_sequence` from migration `0203` (#1836) and skipping pre-0203/unnumbered rows (`work_item_sequence IS NULL`).
  - Added migration `0204_outbox_fanout_attempts.sql` (`fanout_attempts`, `fanout_next_retry_at` on `outbox_events`) and wired `fanOutSubscriptions()` in `apps/worker/src/outbox-poller.ts` with DB-persisted retry/backoff, dead-lettering, and post-commit BullMQ enqueueing.
  - Added unit tests (`event-subscription-fanout.test.ts`, `outbox-poller.test.ts`), real-Postgres fan-out/overlapping-transaction/idempotency isolation tests (`apps/worker/tests/isolation/event-subscription-fanout.isolation.test.ts`), and held-event erasure isolation tests (`apps/api/tests/isolation/event-subscriptions.isolation.test.ts`).
  - Updated `docs/specs/integration-contract.md` (`T7` -> `in progress`, `decidedOnVersion` -> T8, `emailMatched` -> T10) and `docs/tracker/roadmap-tracker.md`.
- **Verification:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm pr:preflight`. Isolation tests require CI / WSL2 Postgres.
