# Service API Keys

- **Owner:** Platform Security / Tenant Admins
- **When to use:** Registering, operating, rotating, disabling, or transferring `source_slug` for an in-tenant service API key (`key_kind = 'service'`).
- **ADR:** ADR-012 Amendment 1 (`#1473`), integration contract D3 (`#1472`, `#1508`).

## `contact_email` Policy (Role or Group Mailbox Only)

`registered_services.contact_email` **must be a role or group mailbox** (for example, `integrations-ops@company.example`), **never an individual person's email address**.

Why this matters (ADR-012 Amendment 1 S7):

- `contact_email` is intentionally **excluded from user data exports** and user erasure because it is operational contact metadata for the service, not a person's profile record.
- If a personal email address were entered by mistake, update it immediately via `PATCH /api-keys/services/:id` to a shared team/role alias.

## Day-to-Day Operations

All mutating operations require a signed-in tenant admin (`apikey:` callers are refused with `403 FORBIDDEN`).

### Registering a service & minting a key

- Call `POST /api-keys` with `keyKind: "service"`, ticket action scopes (excluding `entity:ticket:delete`, and excluding `entity:ticket:transition` until contract T20 adds `servicePermitted`), and either:
  - an existing active `serviceId`, or
  - inline `serviceName`, `serviceContactEmail` (role mailbox), and optional `sourceSlug` (`^[a-z0-9-]{1,64}$`).
- Service keys have a 365-day lifetime (`API_KEY_SERVICE_TTL_DAYS` in `@platform/auth`).
- The existing `api-key-expiry-worker` sends expiry notices at 14 days and 3 days before expiration **to the key's creator** (or current tenant admins if the creator is gone). Emailing `registered_services.contact_email` directly (Q-A2) is tracked as a follow-up on `#1473`.

### Rotating keys

- **Planned rotation:** `POST /api-keys/:id/rotate` — issues a replacement with a new 365-day lifetime and keeps the predecessor valid during the 24-hour overlap window (`API_KEY_ROTATION_OVERLAP_HOURS`).
- **Compromised key:** `POST /api-keys/:id/emergency-rotate` — kills the target (and any live successor) immediately with zero grace period.

### Disabling a compromised or retired service (kill switch)

- Registered services are **disabled, never hard-deleted** (no `DELETE` route exists; see `#1508` and contract D3).
- Disable immediately via `PATCH /api-keys/services/:id` with `{ "status": "disabled" }`.
- Every key linked to the service is rejected with `401` on auth lookup immediately, and its `source_slug` stays reserved.
- **Warning:** re-enabling a disabled service (`status: "active"`) **brings its same existing keys back to life**. For a suspected key compromise, always use `POST /api-keys/:id/emergency-rotate` (zero grace) instead of relying on disable/re-enable.

### Transferring a `source_slug` to a successor service

- Call `POST /api-keys/services/:id/transfer-slug` with `{ "targetServiceId": "<uuid>" }`.
- In one atomic transaction, the source service is disabled, its `source_slug` is cleared, the successor receives the slug, and both changes are written to `admin_audit_log`.
- Pre-T3 work items created without a `source_system` stay with their original creating service and are handled manually by an admin (`#1505`).

### Auditing service actions

- Migration `0188_audit_log_actor_type_service.sql` adds `'service'` to `audit_log_actor_type_check` and `AuditActorType` in `@platform/audit`, ready to distinguish machine callers (`actor_type = 'service'`, `actor_id = 'service:<id>'`) from human users and dual-identity partner keys (`actor_type = 'api_key'`).
- **Status:** the schema type is now available, but third-party routes do **not** yet emit `actor_type = 'service'` — wiring them is tracked as a follow-up on `#1473`. The Admin Third-Party Access Log (`GET /admin/third-party-access-logs`) now queries both `api_key` and `service` rows and resolves `service:<uuid>` names from `registered_services`.
- User erasure (`anonymizeAuditLogForTenant`) keys strictly on `actor_type = 'user'`, so `actor_id` on `actor_type = 'service'` rows is never overwritten.
