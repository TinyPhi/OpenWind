# 2026-12-09 — ClamAV optional in dev and demos, required in stage and production

Owner call: keep ClamAV aside for dev, demo and presentation environments, and make sure it is required in stage and production.

- **Local:** `clamav` is behind the `av` profile; the worker's dependency on it is `required: false`; `.env.example` sets `SKIP_AV_SCAN=true` (every upload marked clean, nothing waits for a scan). Scanning locally is opt-in. An existing `.env.local` needs the line; the docs and changelog say so.
- **Stage and production:** there is no separate "stage" mode in the code (`NODE_ENV` is development, test or production), so stage is production run with `docker-compose.prod.yml`. Three guards: the production compose file takes the profile off (`profiles: !reset []`); `check:prod-compose` fails if ClamAV is not an active service (two new tests, and removing the line from the real file makes the real check fail); and the config already refuses `SKIP_AV_SCAN=true` when `NODE_ENV=production`.
- **Checked:** the dev stack renders without ClamAV by default and with it under `--profile av`; the production check passes with the change and fails without the reset line.
- **Not done:** a live `docker compose up` of either stack (the render and the checker were run, not the containers). A stage that is run with the development compose file, or with `NODE_ENV` unset, would skip the scan; the docs say stage must be run exactly as production.
- **Process note:** the auto-mode classifier refused the first doc writes for this change; the owner then loaded `settings.local.json` and told me to complete it.
