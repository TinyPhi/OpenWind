## 2026-12-27 — `pnpm dev:reset` wipes the right two projects, or refuses

**Session type:** bug fix
**PR:** to be raised
**Branch:** fix/PLAT-TBD-dev-reset-projects
**Issue:** to be filed

Setup gives each checkout its own project names, `openwind-<hash>` and `zitadel-<hash>`. The reset ran a plain
`docker compose down -v` in both folders. Without the name exported, the first one targeted the shared default
`openwind`; with it exported, the second one used the OpenWind name for Zitadel, because the variable beats the file's
own `name:`. Either way one database survived, and the script still said "Reset complete".

- `scripts/lib/dev-reset-plan.ts` works out both names. `../zitadel/docker-compose.yml` is the proof: setup writes the
  project name into it and mounts the checkout's own `gen-pat.mjs`.
- It refuses, and deletes nothing, when that file belongs to another checkout or is missing, when this checkout's
  containers run under a different name, when an exported name has nothing tying it to this checkout, when a project has
  containers from another folder, or when Docker cannot be asked.
- The script names both projects before it asks, passes them with `-p`, and says so when the second step fails.
- `docs/local-setup.md`: an exported `COMPOSE_PROJECT_NAME` does reach the Zitadel folder. The page said it did not.

12 unit tests cover the names and every refusal. Not run: the script itself against Docker.
