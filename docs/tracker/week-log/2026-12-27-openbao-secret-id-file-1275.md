# 2026-12-27 — OpenBao secret ID as a file (#1275, ADR-023 OQ-2)

- Both startup loaders, `env.ts` and `@platform/secrets` accept `OPENBAO_SECRET_ID_FILE`.
- `docker-compose.secret-files.yml` is an opt-in overlay, so an existing deployment does not need new
  files to start. `check:prod-compose --secret-files` renders it.
- Not verified on a running production stack: that the mounted file is readable by each image's user.
- The pgbouncer password, Transit-less start and certificate pinning, folded into #1275, are not done.
