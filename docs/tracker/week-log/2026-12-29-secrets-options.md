# 2026-12-29: production without OpenBao (#1796)

- `SECRETS_PROVIDER=none` (ADR-023 OQ-4: allowed when no credentials are stored, Amendment 1 in #1800).
- The API and worker refuse to start with `none` while any credential is stored (migration 0204, a yes/no function); this includes
  event subscriptions, whose signing secrets are encrypted the same way.
  The worker checks in `index.ts` before it loads `run.ts`, because loading a worker module starts taking jobs.
- `@platform/secrets` throws `EncryptionNotConfiguredError` for every encrypt and decrypt; the API maps it to 409.
- The webhook gateway answers 503 before any lookup, so the answer does not depend on whether a connector exists.
- The API and worker warn at startup. An `http://` `OPENBAO_ADDR` is still refused in production, so the development
  compose file cannot run as production.
- Existing ciphertext is never changed. Docs: `docs/secrets-options.md`.
