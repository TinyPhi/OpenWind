# 2026-12-29: a compose file for managed services (#1798, part 4 of #1764)

- **What:** `docker-compose.managed.yml`, an optional production override with an outside Zitadel, no OpenBao and no
  Superset. Settings come from the environment or `.env.managed.local`. Steps: `docs/choose-your-services.md`.
- **Development passwords:** `docker/postgres/managed/002_role_passwords.sql` replaces the published role passwords when
  the database is created.
- **Check:** `check:prod-compose --managed`. The tests render the real files, so the Zitadel network, OpenBao,
  development passwords and public ports cannot come back unnoticed.
- **Needs:** `SECRETS_PROVIDER=none` (#1797, part 3 of #1764). Until it is merged, the API and the worker refuse to start.
- **Tried:** only Postgres and PgBouncer were started, as a throwaway project: the new passwords work, the published ones
  are refused.
- **Not verified:** a full start, the image builds, the nginx example, and any run against Zitadel Cloud or Novu Cloud.
- **After review (2026-12-31):** its own Compose project and data volumes; Postgres refuses a password that is not letters
  and digits; a command links a tenant to its Zitadel organisation; the admin UI settings are written as JSON; tests for
  the password script on a real Postgres and for bootstrap in a production container; a Doppler section in the guide.
