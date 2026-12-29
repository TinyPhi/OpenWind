## [Unreleased — a production setup for managed services (#1798)]

### Added

- **Run production with your own Zitadel and without OpenBao.** The optional `docker-compose.managed.yml` starts OpenWind
  in production mode with an outside Zitadel, such as Zitadel Cloud. Settings come from the environment or one file, so
  any secrets manager works. It has no Superset, and connector and WhatsApp credentials cannot be saved.
  `check:prod-compose --managed` checks the file. The existing compose files are unchanged. The setup has not been run
  from start to finish yet.
- **A "choose your services" page.** `docs/choose-your-services.md` lists the choices for login, e-mail and secrets, with
  the steps for a first run, updates and the reverse proxy.
- **The built admin UI image reads the idle sign-out settings** (`VITE_IDLE_LOGOUT_ENABLED`,
  `VITE_IDLE_LOGOUT_TIMEOUT_MINUTES`) when it starts.
