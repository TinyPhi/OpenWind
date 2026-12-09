# 2026-12-09 — Debt batch 2: migration runner and lock rule (#1312)

## #1281 G1, two runners at once

The compose `migrate` service and `bootstrap` both run `run-migrations.ts`. **Reproduced first**: two runners started together on an empty database, with the lock bypassed: one exited 1 ("Failed query: CREATE SCHEMA IF NOT EXISTS drizzle ... already exists"), the other 0. With the lock both exit 0 and one logs "Another migration run is in progress; waiting for it to finish."

`withMigrationLock` (`packages/db/src/migration-lock.ts`) takes `pg_try_advisory_lock` on a fixed name (`openwind:run-migrations`) on the runner's one connection (`max: 1`, the lock belongs to the connection), polls once a second, tells the operator every ten seconds, and fails after ten minutes naming how to find the holder. It releases in `finally`, and Postgres releases it if the connection drops. The reporting key sync and the module catalog sync run inside it.

## #1218 G1, #1234 G1, the convention

A CHECK rewrite scanned and locked `admin_audit_log` (0172), and a `DROP INDEX` can wait behind a long query while every write queues behind it (0173). Both migrations documented the lock in comments; nothing required it. In this runner `CREATE INDEX CONCURRENTLY` and `NOT VALID` then `VALIDATE` cannot help: all pending migrations run in one transaction. So the rule is: a migration numbered above 0176 that does an `ALTER TABLE ... ADD/DROP CONSTRAINT`, `ALTER COLUMN ... TYPE` or `SET NOT NULL` on a large table, a `CREATE INDEX` on one, or any `DROP INDEX`, must `SET LOCAL lock_timeout` and carry a `-- Locking:` comment. `migration-lock-safety.ts` holds the list of large tables and the analysis; its test enforces the rule on every new migration, checks every listed table exists, and shows 0172 and 0173 would have been flagged. The rule is in `.claude/rules/db-conventions.md` and the new-migration prompt.

While writing the check: an apostrophe inside a `--` comment ("it's") made a first version read the rest of the file as a string and miss the statement; one left-to-right pass over comments and strings fixed it, with a test.

## Checked

- 7 tests for the lock (5 with a fake connection, 2 on a real database: the second runner waits until the first ends; free again after a success or a throw) and 16 for the lock rule. db typecheck and lint clean.

## #1283 G1, left for the owner

Deleting `success` rows of `automation_executions` after the retention (minimum override 7 days) removes the dedupe guard, so a replay of an event older than that can re-run a rule's side effects (e-mails, webhooks, tickets). The code comment accepts it. Whether a replay that old can occur at all (the outbox, the queue and the dead-letter replay) needs an owner answer, recorded in ADR-015 or in the retention doc; not decided here.
