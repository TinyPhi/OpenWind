# 2026-12-28: `pnpm test:db`

- One command runs every test against its own Postgres and Redis, with the roles and settings of the CI `test` job.
- Tests were also reading the developer's `.env.local`: the config package and the migration runner load it, and Turbo's strict mode drops unlisted variables, which the file then filled. `OPENWIND_NO_ENV_FILE=1` turns that off for this command. A plain `pnpm test` still reads the file.
- While building it, one run applied migrations 0194 to 0196 to the local development database through `.env.local`. The script now sets every database URL and stops if its own database was not migrated.
- Full run: 45 of 45 test tasks pass.
