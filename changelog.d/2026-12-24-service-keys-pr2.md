## [Unreleased — Service API keys minting, transition gate, and source slug routes (#1473 PR 2)]

### Added

- **Service key minting enabled (without `entity:ticket:transition`):** `POST /api-keys` now mints `keyKind: "service"` keys with a 365-day (`TWELVE_MONTHS_MS`) expiry for an existing active `serviceId` or inline registration (`serviceName`, `serviceContactEmail`, optional `sourceSlug`). Inline registrations write a `registered_service` `created` audit entry.
- **Registered services admin routes (disable-only):** Added `GET /api-keys/services`, `PATCH /api-keys/services/:id` (rename, contact email, disable; no `DELETE` route per `#1508` / D3), and `POST /api-keys/services/:id/transfer-slug` (atomic transfer locked in deterministic `id` order that disables the source service, clears its `source_slug`, and assigns it to the active successor; maps `40P01` deadlocks to `409 TRANSFER_CONFLICT`). All mutations refuse `apikey:` callers with `403`. Note: `source_slug` is set **inline at mint plus transfer only** — a service registered without a slug cannot be assigned one later until contract T3 adds assign/release, because transfer requires a source that holds one.

### Changed

- **`entity:ticket:transition` gated for service keys (`#1508`):** `POST /api-keys`, `POST /api-keys/:id/rotate`, and `POST /api-keys/:id/emergency-rotate` reject service keys requesting `entity:ticket:transition` with `422 SERVICE_VERB_NOT_YET_AVAILABLE`; `POST /api/v1/tickets/:id/transitions` rejects `service:<id>` callers with `403 TRANSITION_FORBIDDEN` until contract T20 adds `servicePermitted`.
- **Third-party caller identity for services:** `POST /api/v1/tickets` requires `Idempotency-Key` for service callers (ADR-012 S8); `POST /api/v1/tickets`, `children`, and `comments` allow service keys with `originOidcClientId = null`; `comments` skips mention resolution/auto-grant for service callers (S6); `notification-recipients.ts` excludes `service:*` from notifications.

### Not in this change

- Audit `actor_type = 'service'` schema/writer updates, expiry notices, and runbook documenting `contact_email` as a role/group mailbox (PR 3).
- Lifting the `entity:ticket:transition` gate (contract T20).
