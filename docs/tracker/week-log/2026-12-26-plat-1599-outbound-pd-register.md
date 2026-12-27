# 2026-12-26 — PLAT-1599 Outbound personal-data register (Contract T21)

## Done

- Implemented migration `0194_outbound_data_register.sql` (+ `_journal.json`) with `outbound_data_register_entries`, `outbound_data_register_notices`, forced RLS, composite FKs (`ON DELETE SET NULL (column)`), partial unique index `outbound_data_register_one_active`, `REVOKE ALL` + column-scoped `app_user` grants, `tenant_purge_role` DELETE grants, allow-list identity/retired-row immutability trigger (copied from `0147`), `-- analytics: excluded (...)`, and widened `audit_log_action_check` (`data_register.entry_written`, `data_register.entry_retired`).
- Added Drizzle schema (`outbound-data-register.ts`), composite unique constraint on `connector_credentials(tenant_id, id)`, and code-owned category catalog (`outbound-data-catalog.ts`) exported from `@platform/db`.
- Added `data_register.entry_written` and `data_register.entry_retired` to `@platform/audit` (`index.ts`, `outcome.ts`, `request-kind.ts`).
- Implemented register service (`service.ts`), send-time coverage check & notice/include logic (`coverage.ts`), and RFC 4180 formula-neutralising CSV builder (`csv.ts`).
- Wired `tenant-purge.ts` (under `withTenantPurgeContext` before FK parents), `user-erasure.ts` (redacting `created_by` and manually listed `retired_by` for `user`-kind only; never `service:`), and `seed-every-tenant-table.sql`.
- Added human-admin-only API routes mounted at `/outbound-data-register` (`requireHumanAdmin()` blocks `apikey:*` and `service:*` with 403), `DataRegisterError` mappings in `error-handler.ts`, and fail-closed `export.requested` audit with `nosniff` and `no-store` headers.
- Added Admin UI `OutboundDataRegisterSection` component, **Settings → Data Register** tab, and i18n keys across all 11 locale files.
- Added unit/contract/CSV/route/UI tests and real-Postgres isolation test suite (`outbound-data-register.isolation.test.ts`).
- Updated `docs/client-onboarding.md` (§6.1, §6.4), added `docs/runbooks/user-erasure.md` (+ `README.md`), updated spec task statuses (`RG2`–`RG7`), and added `changelog.d/1599-outbound-personal-data-register.md`.

## Notes

- Windows worktree (`D:/myrepo/openwind-b4-1599`): real-Postgres isolation tests (`pnpm test:isolation`) run in CI or WSL2.
- Does not touch `#65` (parallel approval), `docs/decisions/` (ADRs), or `#4` (schema cache / `redis.keys()`).
- Ready for `/security-review` and PR approval when requested.
