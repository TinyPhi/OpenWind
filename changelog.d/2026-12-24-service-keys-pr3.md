## [Unreleased — Service API keys audit actor type and runbook (#1473 PR 3)]

### Added

- **`actor_type = 'service'` in `admin_audit_log`:** Added migration `0189_audit_log_actor_type_service.sql` (`NOT VALID` + `VALIDATE CONSTRAINT`; the run holds the table lock through the validation, see the runbook's "Deploying migration 0189") widening `audit_log_actor_type_check` to `('user', 'api_key', 'service', 'system')`, and added `'service'` to `AuditActorType` in `@platform/audit`.
- **Service API keys runbook:** Added `docs/runbooks/service-api-keys.md` (linked from `docs/runbooks/README.md`) documenting that `registered_services.contact_email` must be a role or group mailbox (ADR-012 Amendment 1 S7), disable-only lifecycle, atomic `source_slug` transfer, rotation/emergency-rotation, expiry notices, and `actor_type = 'service'` audit rows.

### Fixed

- **A service is never a ticket assignee:** on a tenant with no Zitadel org mapping, a third-party ticket or sub-ticket create stored `assignedTo` as sent, so `service:<id>` or `apikey:<id>` could become the assignee. Such a value now leaves the ticket unassigned, as it already did on tenants with an org mapping.
