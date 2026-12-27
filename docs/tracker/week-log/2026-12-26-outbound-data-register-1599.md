# 2026-12-26 — Outbound personal-data register backend (#1599, T21)

## Summary

Implemented the backend and docs foundation for Integration Contract **T21** (#1599,
`docs/specs/outbound-personal-data-register.md`), unblocking subsequent T7 (#1604) and T10 (#1606)
work on branch `feat/PLAT-1604-contract-phase2` (`D:/myrepo/openwind-b5-phase2`).

## What landed

- **RG2 (schema & migration `0193`):** added `connector_credentials_tenant_id_id_unique`,
  `outbound_data_register_entries` (partial unique index `outbound_data_register_one_active`,
  composite FKs, RLS enabled/forced, `app_user` SELECT/INSERT + column-scoped UPDATE only, NO
  DELETE, `tenant_purge_role` SELECT/DELETE, immutability + identity-guard trigger),
  `outbound_data_register_notices`, and widened `audit_log_action_check` with
  `data_register.entry_written` and `data_register.entry_retired`. Added Drizzle schema and
  `isRegisterConflictViolation`.
- **RG3 (catalog):** added `packages/connector-sdk/src/outbound-data-categories.ts` and contract
  tests.
- **RG4/RG5 (service):** added `apps/api/src/services/outbound-data-register.ts` (host-only
  extraction, atomic versioning/retirement, controller details, send-time coverage filtering, notice
  recording and inclusion, CSV export with UTF-8 BOM and formula neutralization) + unit tests.
- **Purge & erasure:** wired both tables into `PURGED_TENANT_TABLES` (`tenant-purge.ts`, deleted in
  `withTenantPurgeContext`), wired `created_by` and `retired_by` into `USER_REFERENCE_COLUMNS_HANDLED`
  and `eraseUserFromTenant` (user-kind only; `service:` actors untouched), and seeded both tables in
  `seed-every-tenant-table.sql`.
- **RG6 (API + Admin UI):** mounted `/outbound-data-register` with `requireAuth`, `requireRole("admin")`, and
  `requireHumanAdmin` (403 for API keys and service keys, Q-6). Added route unit tests and
  real-Postgres isolation test (`outbound-data-register.isolation.test.ts`, including no-context RLS
  and cross-tenant composite FK refusal). Added `OutboundDataRegisterSection` under Settings
  (plain-text rendering, status filter, CSV/JSON export, open notices with Include, Record Details
  form) and added translation keys to all 11 locales.
- **RG7 (docs):** updated `docs/client-onboarding.md` §6.1/§6.4 and added
  `docs/runbooks/user-erasure.md`.

## Follow-ups

- Run `pnpm test:isolation` in CI / WSL2 (Windows host).
- `/security-review` before opening PR.
- Keep #1599 open until merged.
