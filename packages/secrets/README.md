# @platform/secrets

Encrypts and decrypts connector credentials (`connector_credentials.secrets`) per tenant.
Design: ADR-009 (connector runtime) and ADR-023 (OpenBao as the platform secrets manager).

## API

```ts
import { encryptCredential, decryptCredential } from "@platform/secrets";

const ciphertext = await encryptCredential(tenantId, plaintext);
const plaintext = await decryptCredential(tenantId, ciphertext);
```

- The tenant ID is the encryption context: ciphertext written for one tenant does not
  decrypt as another. This binds ciphertext to a tenant; it is **not** access control. A
  caller that can decrypt can decrypt any tenant's ciphertext by passing that tenant's ID, so
  tenant isolation still rests on tenant-scoped reads and RLS (ADR-023 Decision 8).
- Never log plaintext, and never put it in an error message.

## Providers

`SECRETS_PROVIDER` (from `@platform/config`) chooses where **new** values are encrypted:

| Provider            | Encrypts with                                    | Use                      |
| ------------------- | ------------------------------------------------ | ------------------------ |
| `openbao` (default) | OpenBao Transit, key `OPENBAO_TRANSIT_KEY`       | Every environment        |
| `local`             | AES-256-GCM with a key **published in the repo** | Tests and local dev only |
| `none`              | Nothing: encrypt and decrypt both throw          | Running without OpenBao  |

With `none`, every call throws `EncryptionNotConfiguredError` (`ENCRYPTION_NOT_CONFIGURED`) and
stored ciphertext is left as it is; the API answers 409. Check `isEncryptionConfigured()` first
where a caller needs another answer. See [docs/secrets-options.md](../../docs/secrets-options.md).

Otherwise, decrypt chooses by the ciphertext itself: values starting with `local:` use the local
provider, everything else goes to OpenBao. In production, `local` is refused at startup and
`local:` ciphertext is refused at decrypt. Before relying on that in a database that existed
earlier, run `pnpm --filter @platform/db db:check-local-ciphertext` (read-only; must report
zero). It needs a live database connection: run it with `MIGRATION_DATABASE_URL` pointing at
the production database (or a read replica), not from a laptop checkout.

## Configuration

| Variable                               | Meaning                                                |
| -------------------------------------- | ------------------------------------------------------ |
| `OPENBAO_ADDR`                         | Server URL. Must be `https://` in production           |
| `OPENBAO_TRANSIT_KEY`                  | Transit key name                                       |
| `OPENBAO_ROLE_ID`, `OPENBAO_SECRET_ID` | AppRole login. Required in production                  |
| `OPENBAO_TOKEN`                        | Static token for local dev only; refused in production |

Empty values count as unset.

## Client behavior

- Every request has a 5-second timeout, so with 3 attempts an outage holds a call for roughly
  15 s, not longer.
- Network errors, 429 and 5xx (including 503 while OpenBao is sealed) are retried up to 3
  attempts with short backoff. 4xx responses are not retried.
- The AppRole token is cached, renewed at about 2/3 of its lease, and replaced by a new login
  when renewal is refused or nearly exhausted. Concurrent callers share one login.
- On a 403 the client logs in again once and retries the request; a second 403 fails. A forced
  re-login happens at most once every 5 s, so a policy denial on a busy path doesn't turn every
  request into a login.
- Errors log and throw only a short summary of OpenBao's `errors` (at most 200 characters), not
  the raw response body.
- A static `OPENBAO_TOKEN` is used as is, with no login.
