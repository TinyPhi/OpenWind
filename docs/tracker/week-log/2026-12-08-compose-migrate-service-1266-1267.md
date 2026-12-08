# 2026-12-08 — A migrate service for the dev stack, and the worker loses the migration credential (#1266, #1267)

Both came from ADR-005's recorded answers (the worker credential and the compose `migrate` service), deferred with no issue. The owner chose to add the service.

## Done

- **`docker-compose.yml` (#1266):** `ow-worker` no longer receives `MIGRATION_DATABASE_URL`. Nothing in the worker, the API or the config package reads it (only the `db` package's own scripts do), and ADR-001, ADR-023 and the OpenBao runbook already say it belongs only in bootstrap.
- **`docker-compose.yml` (#1267):** a one-shot `migrate` service reuses the backend's dev image and runs `run-migrations.ts` from `packages/db`: it applies the migrations, syncs the reporting key and the module catalog. `ow-backend` and `ow-worker` wait for it with `service_completed_successfully`, so `docker compose up -d` is enough on a fresh database.
- **`docker-compose.prod.yml`:** `migrate` is put behind a profile nobody activates, so the dev migration credential never starts in production, which migrates through the bootstrap step.
- **`docs/local-setup.md`:** the service table lists `ow-migrate`, and the "module catalog is empty" section says it now runs automatically and gives `docker compose run --rm migrate` for a manual run.
- **`packages/openbao-deploy/src/check-prod-compose.test.ts`:** two tests. One pins that `migrate` is off in the production render and that the checker refuses the render if that override were removed; the other pins that only `migrate` and `bootstrap` hold the migration credential in the base stack.

## Verification

- The service was built and run for real from the worktree against a completely empty database: all 174 migrations applied (the journal has 174), the reporting key and 9 modules synced, 55 tables, exit 0.
- The rendered base config shows `migrate` as the only service holding `MIGRATION_DATABASE_URL` besides the bootstrap profile; the backend and worker both wait for it.
- The `openbao-deploy` tests render the real base, production and rollback files and pass (77, two new). With the production override removed, five of them fail, including the new guard and four existing checks; the file was restored byte-identical.
- ESLint (zero warnings) and `tsc --noEmit` are clean for the test file.

## Left alone

- `pnpm --filter @platform/openbao-deploy check:prod-compose` was not run with a real production environment (it needs the server's `.env.server`); the package tests above render the same files with interpolation off. Run it before the next production deploy.
- Where production migrates is unchanged (the bootstrap step).
- A first `docker compose up -d` now builds one more image target; it shares the backend's layers.
- Two throwaway databases (`platform_test_1255`, `platform_test_1267`) remain on the local Postgres; the destructive-command guard blocks dropping them from here.
