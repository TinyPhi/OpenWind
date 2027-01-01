# 2026-12-31: event subscriptions infrastructure (#1237)

- **What:** Implemented the `#1237` event subscriptions mechanism per `docs/specs/event-subscriptions.md`:
  - Migration `0200_event_subscriptions.sql`: `event_subscriptions`, `event_subscription_deliveries`,
    `event_subscription_attempts`, and `work_item_event_sequences` with `ENABLE` + `FORCE` RLS,
    explicit `app_user`/`tenant_purge_role` grants, `-- analytics: excluded` annotations,
    `outbox_events.subscriptions_fanned_out_at` + partial index + backfill,
    `outbound_data_register_entries.event_subscription_id` composite FK + guard trigger update, and
    `admin_audit_log` actions. Wired into `tenant-purge.ts`, `user-erasure.ts`, and
    `seed-every-tenant-table.sql`.
  - Extended `assertEgressAllowed` in `@platform/connector-sdk` with `extraBlockedCidrs` (`SSRF_BLOCK_CIDRS`),
    plus `validateSubscriptionUrlSyntax` and dual-`v1` `signEventSubscriptionRequest`.
  - Added `eventSubscriptionQueue` (12 attempts, 45 s exponential backoff), `event-subscription-worker.ts`,
    independent `fanOutSubscriptions()` in `outbox-poller.ts`, 7-day held expiry + 30-day cleanup in
    `retention-sweep.ts`, and `outbound_delivery_attempts_total` in `@platform/telemetry` (ADR-010 OQ-5).
  - Added `/event-subscriptions` admin routes and `/api/v1/event-subscription` service-key routes,
    unit tests, and `apps/api/tests/isolation/event-subscriptions.isolation.test.ts`.
- **Next:** PR 2 (T7 `#1604`) for `work_item.*` outbox-to-subscription emission, per-item sequence
  assignment in producer transactions, contract tests, and held-event erasure tests.
