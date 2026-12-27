## [Unreleased — outbound personal-data register backend (#1599, integration contract T21)]

### Added

- Per-tenant outbound personal-data register (`outbound_data_register_entries` and `outbound_data_register_notices`, migration `0193`) with RLS, immutability and identity-guard triggers, tenant-purge and per-user erasure wiring, a single code-owned category catalog in `@platform/connector-sdk`, atomic write/version/retire and send-time coverage helpers, and human-admin-only API routes (`/outbound-data-register`) including CSV/JSON export with formula neutralization.
- Added the outbound personal-data processing category to `docs/client-onboarding.md` §6.1/§6.4 and `docs/runbooks/user-erasure.md`.

### Upgrade notes

- Migration `0193` creates `outbound_data_register_entries` and `outbound_data_register_notices`, adds `connector_credentials_tenant_id_id_unique`, and widens `admin_audit_log`'s `audit_log_action_check` with `data_register.entry_written` and `data_register.entry_retired` (`SET LOCAL lock_timeout = '5s'`). Deploy at a quiet time.
