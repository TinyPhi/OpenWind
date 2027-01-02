# 2027-01-02 — Event Emission & Per-Item Sequence (#1604, Contract T7)

- **Branch / Issue:** `feat/PLAT-1604-event-emission` (Refs #1604)
- **What changed:**
  - Added strict contract envelope and per-`eventType` Zod schemas (`EventSubscriptionDataSchema`, `validateEventSubscriptionData`) in `packages/connector-sdk/src/outbound-envelope.ts` enforcing `integration-contract.md` §I and R4 (no domain fields, no raw internal user IDs), with contract tests.
  - Added `apps/worker/src/event-subscription-fanout.ts` with atomic per-work-item sequence generation (`nextWorkItemEventSequence` via `INSERT ... ON CONFLICT DO UPDATE` on `work_item_event_sequences`) and tenant-scoped idempotent fan-out (`fanOutOutboxEvent`).
  - Wired `fanOutSubscriptions()` in `apps/worker/src/outbox-poller.ts` to fan out `entity.created`, `entity.assigned`, `workflow.transitioned`, and `workflow.sla_breached` inside `withTenantContext`, enforcing `workflowIds`, C1 service reachability, `held` vs `queued` status, and post-commit BullMQ enqueueing.
  - Added unit tests (`event-subscription-fanout.test.ts`), real-Postgres fan-out/sequence concurrency/idempotency isolation tests (`apps/worker/tests/isolation/event-subscription-fanout.isolation.test.ts`), and held-event erasure isolation tests (`apps/api/tests/isolation/event-subscriptions.isolation.test.ts`).
  - Updated `docs/specs/integration-contract.md` (`T7` -> `done`) and `docs/tracker/roadmap-tracker.md`.
- **Verification:** `pnpm --filter @platform/connector-sdk test`, `apps/worker` unit tests (`outbox-poller.test.ts`, `event-subscription-fanout.test.ts`), `pnpm typecheck`, `pnpm lint`, `pnpm changelog:check`, `pnpm typecheck:scripts`, and `pnpm check-module-names`. Isolation tests require CI / WSL2 Postgres.
