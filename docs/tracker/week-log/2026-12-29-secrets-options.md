# 2026-12-29: production without OpenBao (#1796)

- `SECRETS_PROVIDER=none` (ADR-023 OQ-4, still deferred: needs a maintainer decision before merge).
- `@platform/secrets` throws `EncryptionNotConfiguredError` for every encrypt and decrypt; the API maps it to 409.
- The webhook gateway answers 503 before any lookup, so the answer does not depend on whether a connector exists.
- The API and worker warn at startup. An `http://` `OPENBAO_ADDR` is still refused in production, so the development
  compose file cannot run as production.
- Existing ciphertext is never changed. Docs: `docs/secrets-options.md`.
