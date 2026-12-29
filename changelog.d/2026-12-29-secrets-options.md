## [Unreleased — production can run without OpenBao (#1796)]

### Added

- **`SECRETS_PROVIDER=none` starts the API and worker without OpenBao.** Connector and WhatsApp credentials then
  cannot be saved or used, and are never stored unencrypted: the API answers `ENCRYPTION_NOT_CONFIGURED`, and
  `NOTIFY_WHATSAPP_ENABLED=true` is refused at startup. Both log a warning when they start with `none`. The default is still `openbao`. See `docs/secrets-options.md`.
