# 2026-12-08 — An API key's creator is told before it expires (#1254, e-mail half)

The owner chose both an e-mail and a banner. The banner is #1284. This entry is the e-mail, which closes #1254 once both are merged.

## Done

- **Worker `api-key-expiry-worker.ts`:** every 6 hours (and on start) it lists the active tenants, then reads each tenant's keys inside an ordinary tenant-scoped transaction. A key that expires within 14 days gets one in-app notification and the usual e-mail for the creator, at the tightest threshold it has crossed (14, then 3 days). The notice links to `/api-keys`.
- **Once only:** migration 0174 adds `api_keys.expiry_notice_days`, the tightest threshold already sent. It is claimed with a conditional UPDATE in the same transaction that writes the notification, so two worker instances cannot both send it, and a failed write rolls the claim back so the next run retries. A key's `expires_at` never changes (a replacement is a new row), so one column is enough; no notices table was needed, which also means no change to tenant purge, erasure or export coverage.
- **Skipped on purpose:** revoked and already expired keys; a key whose replacement is live (the rotate route already told its owner); a key with no recorded creator (minted before migration 0053, logged as a warning).
- **Migration 0174** also adds `api_key.expiring` to the `notifications.type` CHECK, re-listing every value from 0160.
- **No new database role:** reading tenant by tenant under RLS avoids a cross-tenant sweeper role. The cost is one indexed query per active tenant every 6 hours.

## Tests

- 8 unit tests for the threshold rule; 13 real-database tests: notice at 14 days with link and body, no repeat on later runs, second notice at 3 days, only the 3-day notice for a late key, skipped keys of every kind, replacement live vs revoked, tenants kept apart, a suspended tenant skipped, angle brackets stripped from the name, and a stale reader unable to re-send a claimed threshold.
- The real-database run found a bug the mocked tests could not: a `Date` bound directly in the raw replacement check was not serialised, so every tick silently sent nothing. It is now passed as an ISO string with a cast.
- Without the conditional claim, the stale-reader test fails; without the replacement check, the replacement test fails. Both files were restored byte-identical. All 36 worker isolation files and the 17 api key, notification and erasure isolation files pass.

## Left alone

- ADR-012 OQ-1 still reads "Still open". Recording that it is answered is a human edit. The `X-API-Key-Expires-At` header in the Phase A spec (R12) is still not built.
- The notice goes to the creator only, as decided. `application_contact_email` (the partner's contact) is not used.
- A creator who has left the tenant still gets a notification row that no one reads; the admin banner (#1284) covers that case.
