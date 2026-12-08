# 2026-12-08 — org-directory boundary rule and an erasure test (#1262, ADR-029)

Follow-up from the ADR review of 2026-12-08. `packages/org-directory` imports `@platform/auth`, `config`, `db` and `logger`, but nothing enforced that, and only the purge half of the table's data lifecycle had a real-database test.

## Done

- **Boundary, two places:** a dependency-cruiser rule (`org-directory-allowed-packages`) and an ESLint `no-restricted-imports` block for `packages/org-directory`, both allowing only `db`, `auth`, `config` and `logger` (and the package itself). `CLAUDE.md`'s dependency rule lists the line.
- **`apps/api/tests/isolation/org-directory-erasure.isolation.test.ts`:** five tests on real Postgres for per-user erasure of `org_employees`: the employee's row is deleted and their direct reports move to the former manager; the reports of a parentless employee move to the tenant root; every remaining employee stays reachable from the root; another tenant's row for the same user id is untouched; erasing twice, or erasing a user with no org row, changes nothing.

## Tests and checks

- `pnpm dep:check`: no violations across 1439 modules. A temporary probe file importing `@platform/teams` (by specifier and by relative path) is refused by both ESLint and dependency-cruiser; the probe was removed.
- The new erasure tests pass (5 of 5). With the reparent step in `user-erasure.ts` deliberately broken, four of the five fail (the cross-tenant one correctly keeps passing); the file was restored.
- Purge: `tenant-purge-full-coverage.isolation.test.ts` passes (5 of 5), and its every-table fixture seeds `org_employees` rows, so purge coverage was already in place. No new purge test was needed.
- ESLint on `packages/org-directory/src` and the new test is clean; `tsc --noEmit` clean in `apps/api`.

## Left alone

- ADR-029 itself is unchanged: it is still Proposed, and its open question 1 is answered by this change once merged.
- The ESLint rule uses a negated glob (`@platform/*` minus the allowed four), so a new allowed dependency means editing both the rule and `package.json`.
