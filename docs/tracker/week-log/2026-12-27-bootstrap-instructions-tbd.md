## 2026-12-27 — bootstrap prints commands that exist

**Session type:** bug fix
**PR:** to be raised
**Branch:** fix/PLAT-TBD-bootstrap-instructions
**Issue:** to be filed

- Without credentials, bootstrap said to run `setup.bat` in the `zitadel` folder and then `setup.sh --pat <token>`. That
  folder has no such script, and neither setup script takes an argument. It now says to run setup, or to set
  `ZITADEL_SETUP_PAT`, which `docker-compose.yml` passes on.
- At the end it said to `docker compose restart` to apply the new credentials. A restart keeps the old ones
  (`docs/local-setup.md` says so). It now gives `up -d --force-recreate`, which setup already runs by itself.
- "Reset everything" wiped only OpenWind's side. It now points to the section in `docs/local-setup.md`.
- `bootstrap.sh` and `bootstrap.ps1` no longer mention `--pat`.

Text only, checked against both setup scripts and the compose file; no test.
