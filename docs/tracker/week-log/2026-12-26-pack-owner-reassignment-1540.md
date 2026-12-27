# 2026-12-26 — Solution pack owner reassignment (#1540)

## Summary

- Added migration `packages/db/migrations/0194_pack_owner_reassigned_audit_action.sql` (and `meta/_journal.json` entry) widening `action` CHECK constraints on `admin_audit_log` and `platform_admin_audit_log` to allow `'pack.owner_reassigned'`.
- Added `apps/worker/src/demo-pack/owner-reassign.ts` with `parseManagedScheduleRuleNames`, `listStalePackOwners`, `reassignStaleScheduleRulesInTx`, and `reassignPackOwner`.
- Exported `assertOwnerIsTenantAdmin` from `apps/worker/src/demo-pack/apply.ts` for reuse and added `ownerUserId` to normal `pack.applied` platform audit metadata.
- Wired `demo:stale-owners` and `demo:reassign-owner` into `apps/worker/src/demo-pack/cli.ts`.
- Added unit tests (`apps/worker/src/demo-pack/owner-reassign.test.ts`) and real-Postgres isolation tests (`apps/worker/tests/isolation/solution-pack-owner-reassign.isolation.test.ts`).

## Open human decisions

- ADR-022 Amendment 2 (and optional ADR-017 Decision 5 line) remain human-only edits.
- `tenant_pack_versions.applied_by` is not matched by `USER_REFERENCE_COLUMNS_HANDLED` in `apps/api/src/services/user-erasure.ts`; a human decision is needed on whether to redact or explicitly exempt it on GDPR per-user erasure.
