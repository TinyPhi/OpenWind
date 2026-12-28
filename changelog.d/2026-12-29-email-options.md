## [Unreleased — notification e-mail can go through Novu (#1764)]

### Added

- **Send notification e-mail through Novu.** With `NOTIFICATION_PROVIDER=novu`, OpenWind sends ticket notifications,
  platform admin sign-in codes and key expiry notices through Novu Cloud or a Novu you host, without a delivery service
  of your own. The default is `service`, which works as before. `pnpm setup:novu` creates the e-mail template. Steps:
  `docs/email-options.md`.

### Changed

- **`NOVU_API_KEY` is required only for `NOTIFICATION_PROVIDER=novu`.** OpenWind did not use it before, but did not start
  without it.
- **`.env.example` no longer sets a delivery service address.** A copied file used to send notification data to an outside
  address. An existing `.env.local` keeps its value: remove `NOTIFICATION_SERVICE_URL` there if you do not use that
  service.
