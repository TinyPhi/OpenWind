## 2026-12-24 — Solution packs: the dry run previews config SQL

**Session type:** Code
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1497-dry-run-preview`

Closes #1497, a follow-up from the approval review of #1490 (ADR-022 Amendment 2, Decision 5: no production
solution pack is applied until a dry run previews its configuration).

### Done

- **`apps/worker/src/demo-pack/apply.ts`:** in a solution-mode dry run, after the schedule and automation rules
  are planned, each `config/*.sql` file runs inside the apply transaction exactly as an apply runs it (mode guard,
  file, tenant guard). The transaction is then rolled back by a private `DryRunRollback` error that carries the
  result out. `ApplyResult.configPreview` lists, per file, each table it changed with rows inserted, updated and
  deleted. A failing file is reported as `dry-run: <file> failed: <error> — nothing was written`, and no
  `last_error` is recorded. The error keeps the database's own message (taken from Drizzle's `cause`), so a guard
  that fires says why, for example "pack config SQL changed the tenant setting or the role".
- **`cli.ts`:** prints the preview in place of the old "not previewed" note.
- **Tests:** unit tests in `solution-apply.test.ts`, and `tests/isolation/solution-pack-dry-run.isolation.test.ts`
  against real Postgres: the preview's per-table counts, no row left behind in any config, version or audit table,
  a failing second file rolling back the first, the tenant guard's message reaching the operator, and a sandbox tenant
  refused.

### Good to know

- **The counts come from `pg_stat_xact_user_tables`, not the driver.** postgres-js returns only the last statement's
  result for a multi-statement query, and its count was wrong too, so command tags could not be the preview. The
  server's own per-transaction counters are exact, cover every table (trigger writes included), and `app_user` can
  read them. An `UPDATE` counts each row version, so two updates of one row show as 2.
- **The preview runs after the rules are planned**, the same order as a real apply, so on a first apply a schedule
  rule for a type the config SQL creates is still reported missing. That predates this change.
- `loader.test.ts` has three tests that fail on Windows (symlink permission, path separator) and pass on Linux CI.

### After review (abmish, PR #1511)

- **The dry run refuses when `track_counts` is off.** Checked on Postgres 16.15: with it off, 40 inserts and 45
  updates in one transaction left `pg_stat_xact_user_tables` at zero, so the preview would have shown "no rows
  changed". The dry run now reads `SHOW track_counts` before the first non-empty file and refuses unless it is `on`;
  unit tests cover `off` and a missing value.
- **A dry run with refused edits says the real apply would not run**, config SQL included.
- **New runbook `docs/runbooks/solution-pack-dry-run.md`:** the preview is counts per table, not rows (names are in
  the planned changes); a dry run advances sequences and holds row locks until the rollback, so run large ones
  off-peak; what to do when `track_counts` is off.
- **Merged `main`** (#1513, #1518, #1519). The dry-run isolation test now mocks `readUserRoles` and seeds
  `zitadel_org_id`, so #1513's owner check accepts its owner.

### Security review (#1511)

No critical, high or medium findings: the rollback, tenant isolation and the `{TENANT_ID}` substitution are clean.
Fixed from the low findings:

- **Timeouts:** the dry run sets `statement_timeout` 60 s and `lock_timeout` 5 s for its config SQL, so it
  cannot hold tenant rows for long or queue behind tenant locks. Isolation test: a row held by another
  transaction makes the dry run fail with 55P03.
- **A trace:** each dry run logs `solution pack dry run` with tenant, pack, version, actor and owner.
- **Isolation coverage:** a second tenant whose rows must stay unchanged, and config SQL writing that tenant's
  row is refused by RLS (42501).
- **Runbook:** the timeouts, the log line, and that error text can quote tenant values.

Moved to #1527, which owns the lint: forbidding session advisory locks and `pg_sleep` in pack SQL.
