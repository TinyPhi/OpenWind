# 2026-12-27 — erasure follow-ups (#1722, #1723, #1724)

- #1722: `eraseUserFromTenant` takes `lockTenantPacks` before its first write. A two-transaction test fails on the old order.
- #1723: the backfill's `updated` audit entry no longer carries the user id in its metadata.
- #1724: tests for a throwing erasure (listed in `failed`, nothing changed, script exits 1) and for the WhatsApp opt-out running after the commit and not on a dry run.
