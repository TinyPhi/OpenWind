## [Unreleased — Service API keys audit actor type and runbook (#1473 PR 3)]

### Added

- **`actor_type = 'service'` in `admin_audit_log`:** Added migration `0189_audit_log_actor_type_service.sql` (using `NOT VALID` + `VALIDATE CONSTRAINT` to avoid blocking traffic) widening `audit_log_actor_type_check` to `('user', 'api_key', 'service', 'system')`, and added `'service'` to `AuditActorType` in `@platform/audit`.
- **Service API keys runbook:** Added `docs/runbooks/service-api-keys.md` (linked from `docs/runbooks/README.md`) documenting that `registered_services.contact_email` must be a role or group mailbox (ADR-012 Amendment 1 S7), disable-only lifecycle, atomic `source_slug` transfer, rotation/emergency-rotation, expiry notices, and `actor_type = 'service'` audit rows.
