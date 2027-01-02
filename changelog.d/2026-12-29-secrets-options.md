## [Unreleased — production can run without OpenBao (#1797)]

### Added

- **`SECRETS_PROVIDER=none` starts the API and worker without OpenBao.** Connector and WhatsApp credentials and
  event subscriptions then cannot be saved or used, and no secret is stored unencrypted: the API answers `ENCRYPTION_NOT_CONFIGURED`, and
  `NOTIFY_WHATSAPP_ENABLED=true` is refused at startup. Both refuse to start with `none` while any of them is
  saved, and log a warning when they do start. The default is still `openbao`. See `docs/secrets-options.md`.
