## [Unreleased — setup can use a Zitadel you already run (#1776)]

### Added

- **Setup can use your own Zitadel, including Zitadel Cloud.** With `ZITADEL_DEPLOYMENT=external`, setup starts no
  Zitadel and configures the one at `ZITADEL_URL` (https only). It does not change the organisation's sign-in policy or
  make anyone an admin, only people with an OpenWind role can sign in, and it stops if the organisation already has an
  OpenWind project that it did not create or whose role check is off. The default is `local`, which works as before. Setup in this mode has not been verified against
  Zitadel Cloud yet. Steps: `docs/identity-options.md`.
- **You can choose whether setup creates the demo users.** `BOOTSTRAP_DEMO_USERS` is on by default for a local Zitadel
  and off for an external one.

### Changed

- **A production bootstrap no longer creates the demo users**, because their password is public. Set
  `BOOTSTRAP_DEMO_USERS=true` if you do want them. Demo users that already exist stay: remove them in the Zitadel console.
