## 2026-12-26 — the audit filter test checks that the owner bypasses RLS (#1653)

**Session type:** Test
**PR:** the one that closes #1653
**Branch:** `test/PLAT-1653-owner-bypasses-rls-check`

### Done

- `audit-actor-type-filter.isolation.test.ts`: the test of the query's tenant filter without RLS now fails if the
  owner connection stops bypassing RLS, or if `admin_audit_log` gets `FORCE ROW LEVEL SECURITY`.
- That takes two checks. A read without a tenant filter must return both tenants' rows. The table's `FORCE` flag
  must be off: the read alone would miss it in CI, where the owner is a superuser and bypasses even that.

### Verification

- Run on Postgres 16 as a superuser, like CI. On a copy of the database with `FORCE` added, the old test still
  passes and the new one fails.
