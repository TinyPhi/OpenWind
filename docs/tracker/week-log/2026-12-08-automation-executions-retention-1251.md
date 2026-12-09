# 2026-12-08 — Automation execution history is swept after 90 days (#1251)

ADR-001 MT-05 left `automation_executions` out of the retention sweep, so it grew without bound. Each row keeps a copy of the triggering event, which mirrors record fields and can hold personal data. The owner chose 90 days, with the existing per-tenant override and hold.

## Done

- **`apps/worker/src/retention-sweep.ts`:** `sweepTenant` deletes a tenant's `automation_executions` older than the noise window (`RETENTION_DEFAULT_DAYS`, 90, or the tenant's `retention_days`), in batches under the tenant context with the explicit `tenant_id` filter, and reports `automationExecutions` in its result and in the existing `openwind_retention_deleted_rows_total{table,class="noise"}` metric. A tenant on retention hold is skipped like every other table.
- **No migration:** `app_user` already holds DELETE on the table (checked on a freshly migrated database), nothing references execution rows (the foreign key points to the rule), and the sweep follows the same shape as the other operational tables.
- **`docs/specs/retention-classes.md`:** item 7 lists the table and why.

## Tests

- The real-database retention test now seeds a rule and two executions (100 and 10 days old) per tenant: the old one goes and the recent one stays, a held tenant keeps both, another tenant's rows are untouched, the result reports the count, and a new test shows a tenant's `retention_days: 7` override deletes both.
- With the new sweep step removed, exactly three of the seven tests fail; the file was restored byte-identical.
- The mocked unit test that pins the ordered list of swept tables and the one that checks every new delete is tenant-scoped and uses the 90-day window were updated for the sixth table. Worker unit tests: 54 files, 672 tests pass. `tsc --noEmit` and ESLint (zero warnings) are clean.

## Left alone

- The dedupe index on `(rule, transition event)` relies on recent success rows; a replay of an event older than the window is not a case it covers, and 90 days is far outside any replay.
- No index on `(tenant_id, created_at)` was added: the sweep deletes in batches through the existing tenant index, like the neighbouring tables. If a tenant's execution history is ever very large, measure first.
- ADR-001 MT-05's table row still reads "Partially resolved"; recording the closure there is a human-authored ADR edit.
