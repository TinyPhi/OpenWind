# 2026-12-28: setup with an external Zitadel (#1773, part of #1764)

- **What:** first PR of #1764. `ZITADEL_DEPLOYMENT=local|external` chooses whether setup starts Zitadel or configures one
  that already runs. `BOOTSTRAP_DEMO_USERS` chooses whether the demo users are created (default: on for local, off for
  external). Nothing changes for anyone who sets neither.
- **Shared Zitadel:** setup stops before it changes an OpenWind project it did not create, and turns on the project's role
  check, so only people with an OpenWind role can sign in.
- **Docs:** steps in `docs/identity-options.md` and `SETUP.md`; both settings in the example env files.
- **Tested before this PR:** sign-in, role checks and ticket work against Zitadel Cloud, on a test deployment.
- **Not verified:** the new setup mode against Zitadel Cloud, and sandbox creation and user deletion there.
- **After review (2026-12-29):** setup stops when an existing project's role check is off, looks at the project before it
  makes a key, saves `ZITADEL_URL` in `.env`, and clears the setup token from `.env.local` once a key works. A production
  bootstrap creates no demo users by default.
- **Next in #1764:** a compose file without the local Zitadel network, and without an address saved in the tracked `.env`.
