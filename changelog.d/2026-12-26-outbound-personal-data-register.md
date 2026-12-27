## [Unreleased — per-tenant outbound personal-data register (contract T21, #1599)]

### Added

- **Per-tenant outbound personal-data register (`outbound_data_register_entries`, `outbound_data_register_notices`, migration `0195`):** Forced RLS, composite FKs with `ON DELETE SET NULL (column)`, partial unique index `outbound_data_register_one_active`, `REVOKE ALL` + column-scoped `app_user` grants, `tenant_purge_role` DELETE grants, allow-list identity/retired-row immutability trigger (`0147` pattern), and `-- analytics: excluded (...)`.
- **Code-owned category catalog & register services:** Single source of truth in `@platform/db` (`work_contact_email`, `evidence_link_url`, `evidence_reference`, `free_text_note`), atomic write/version/retire operations with `409 REGISTER_CONFLICT`, send-time coverage check (null-and-record + deduplicated notices), and RFC 4180 formula-neutralising CSV/JSON export with `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
- **Human-admin-only API routes & Settings → Data Register UI:** Mounted at `/outbound-data-register`; rejects non-admins, API keys (even `admin` scope), and service keys with `403`. Added all 11 locale key sets, `docs/client-onboarding.md` §6.1/§6.4 updates, and `docs/runbooks/user-erasure.md`. Unblocks contract T7 (#1604) and T10 (#1606).
