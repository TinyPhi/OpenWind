## 2026-12-28 — setup, reset and backup scripts keep the right data (#1788)

**Session type:** bug fix

- **`pnpm dev:reset`** ran a plain `docker compose down -v` in both folders. Setup gives each checkout its own project
  names, so one of the two commands always hit the wrong project: the shared `openwind`, or, with
  `COMPOSE_PROJECT_NAME` exported, the OpenWind name for Zitadel. `scripts/lib/dev-reset-plan.ts` now works out both
  names from `../zitadel/docker-compose.yml`, which setup writes with the checkout's path in it, and refuses when
  something does not match, an exported name that setup did not derive for this checkout included. The script names
  both projects before it asks.
- **`setup.sh`** looked for the leftover Zitadel volume under an old name. It now looks for this checkout's own volume
  and stops when `.env.local` has no key for it. It does not delete the volume: it holds every Zitadel user, and the
  OpenBao runbook tells servers to remove `.env.local`. It saves a new key before it starts Zitadel, so a first run
  that fails there can be repeated. The script also enters its own folder first.
- **`backup.sh`** and the documented restore read `FILES_STORAGE_PATH_HOST` from the shell only. The new
  `scripts/files-storage-path.sh` looks in the shell, then `.env`, then uses the default, as Compose does.
- **`setup:superset-oauth`** treats Zitadel's "No changes" answer as success, as `bootstrap.ts` already did.
- **Bootstrap** no longer prints `setup.sh --pat`, a `zitadel/setup.sh` or a plain restart: the first two do not exist
  and a restart keeps the old credentials.

Tested: the decisions and the path lookup, by unit tests; `setup.sh` as text. Not run: any of the scripts against Docker
or Zitadel.

Still open: `scripts/setup.ps1` deletes the Zitadel volume without asking when `.env.local` has no key.
`dev:reset` cannot see volumes left under another project name once their containers are gone.
