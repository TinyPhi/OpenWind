## [Unreleased — Service API keys schema and foundation (#1473 PR 1)]

### Added

- **Service API keys foundation (#1473 PR 1):** Added `registered_services` table with forced tenant RLS (migration `0187_registered_services.sql`), nullable `source_slug` column with format CHECK and per-tenant unique index (not filtered by status, so disabled services keep their slug reserved for the integration contract #1472), and `api_keys.key_kind` (`'partner' | 'service'`) / `service_id`. `requireActingPerson` rejects `X-Acting-Person-Token` on service keys, still requires it on partner keys, rejects disabled services, and resolves caller identity `service:<id>`. Per-`(key, person)` rate limiting is skipped for service keys while per-tenant and per-key limits remain active.
- **Rotation support for service keys:** `POST /api-keys/:id/rotate` preserves `keyKind = 'service'` and `serviceId`, rejects disabled or missing registered services before hashing, and uses a 365-day (`TWELVE_MONTHS_MS`) expiry instead of the 90-day partner key expiry.

### Changed

- **Signed-in person required to mint or rotate API keys:** `POST /api-keys` and `POST /api-keys/:id/rotate` now reject callers whose `auth.userId` starts with `apikey:` with `403 FORBIDDEN` before hashing or writing to the database.
- **Service key minting gated in PR 1:** Valid `POST /api-keys` requests with `keyKind: "service"` still run full input validation (`422` for `oidcClientId`, `externalIssuer`, `externalOrgId`, delete scope, or invalid `serviceId`/inline fields), then return `501 SERVICE_KEYS_NOT_YET_AVAILABLE` before inserting any `registered_services` or `api_keys` row.

### Not in this change

- Enabling service key minting (gated until caller identity in PR 2 and audit `actor_type='service'` in PR 3 land).
- Disable-service route (kill switch), inline `registered_services` audit entry, `contactEmail` erasure/processing-record handling, and per-service rate limiting (planned for PR 2/3).
