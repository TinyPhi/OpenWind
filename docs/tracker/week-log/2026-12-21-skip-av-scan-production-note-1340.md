# 2026-12-21 — `SKIP_AV_SCAN` production note in `.env.production.example` (#1340)

- **Done (by the owner):** `.env.production.example` now says `SKIP_AV_SCAN` must be false or unset in production and on any server that prospects or customers sign in to, and sets `SKIP_AV_SCAN=false`. That file is protected from the agent's tooling, so the owner wrote the lines.
- **Checked:** nothing parses the example file; `packages/config/src/env.ts` reads the string "false" as false and refuses `true` when `NODE_ENV=production`.
- **#1340 left:** one live `docker compose up` of each stack (not run; the local stack is in use), and optionally dropping the Zitadel Cloud price numbers from `docs/identity-options.md`.
