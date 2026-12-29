# 2026-12-28: setup with an external Zitadel (#1773, part of #1764)

- **What:** first PR of #1764. `ZITADEL_DEPLOYMENT=local|external` chooses whether setup starts Zitadel or configures one
  that already runs. `BOOTSTRAP_DEMO_USERS` chooses whether the demo users are created (default: on for local, off for
  external). Nothing changes for anyone who sets neither.
- **Shared Zitadel:** setup stops before it changes an OpenWind project it did not create, and turns on the project's role
  check, so only people with an OpenWind role can sign in.
- **Docs:** steps in `docs/identity-options.md` and `SETUP.md`; both settings in the example env files.
- **Tested before this PR:** sign-in, role checks and ticket work against Zitadel Cloud, on a test deployment.
- **Not verified:** the new setup mode against Zitadel Cloud, and sandbox creation and user deletion there.
- **Next in #1764:** a compose file without the local Zitadel network, where a manual `docker compose up` needs no
  exported `ZITADEL_URL`.
