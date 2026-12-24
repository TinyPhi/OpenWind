# Week Log — Solution Packs (#1474, ADR-022 Amendment 2)

Date: 2026-12-24
Branch: `feat/PLAT-1474-solution-packs`

## Summary

- Added migration `0186_tenant_pack_versions.sql` (numbered `0186`; `0185` is reserved for `#1473`) creating tenant-scoped RLS table `tenant_pack_versions` with `row_hashes jsonb` for deterministic edit detection, adding nullable `metadata jsonb` to `platform_admin_audit_log` (without widening `platform_admin_role` grants), and widening both `platform_admin_audit_log` and `admin_audit_log` action CHECK constraints with `'pack.applied'`.
- Extended `packages/db/src/schema/platform.ts`, `packages/db/src/platform-admin-audit.ts`, and `@platform/audit` (`AuditAction`, `outcome.ts`, `request-kind.ts`).
- Extended `apps/worker/src/demo-pack/`:
  - `schema.ts`: added `mode` (`"demo" | "solution"`, default `"demo"`), optional `personas` (validated per mode in `validate.ts`), and `outboundActions`.
  - `loader.ts`: passed `mode` and `outboundActions` to `lintPackFiles`; skipped `verify.json` persona checks in `solution` mode.
  - `validate.ts` & `lint.ts`: enforced solution-mode bans on personas/records/teams/services/on-call/past `firstFire` and undeclared outbound actions in both JSON and SQL.
  - `apply-config.ts`: added deterministic SHA-256 content hashing and upgrade tracking to refuse overwriting tenant-edited rows (even same-second 1-field edits).
  - `apply.ts`: added `assertApplicableTenant` mode gate, `realTenantGuardSql`, idempotent version check, dry-run support, dual audit logging (`platform_admin_audit_log` + `admin_audit_log`), and explicit `--owner`.
  - `cli.ts`: added `--owner` and `--dry-run`; refused `--wipe` and `--grant-roles` for solution packs.
- Filtered `listDemoPacks()` in `apps/api/src/lib/demo-packs.ts` so solution packs never appear in the sandbox picker.
- Added unit tests and `tenant-pack-versions.isolation.test.ts`.
