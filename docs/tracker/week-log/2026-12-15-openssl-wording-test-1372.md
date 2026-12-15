# 2026-12-15 — accept varying OpenSSL AEAD error wording in `connector-credential` test (#1372)

`pnpm test:scripts` failed on Node 26 (`v26.14.0`) because `scripts/lib/connector-credential.test.ts` ("tenant binding (local provider) > a value encrypted for tenant A decrypts for A but not for B") pinned OpenSSL's exact error message `/unable to authenticate data/`, whereas Node 26's OpenSSL build raises `error:1C800064:Provider routines::bad decrypt`.

- **Updated the assertion:** `decryptCredentialLocal(TENANT_B, ciphertext)` now checks that decryption rejects with an `Error` at the AES-GCM auth step (not a ciphertext-format error) and does not leak the plaintext, instead of matching one OpenSSL build's error text.
- **Note on the issue text:** `#1372` named `scripts/lib/bootstrap-secrets.test.ts`, while the failing test is in `scripts/lib/connector-credential.test.ts`; `git grep` confirmed no other test in the repo asserts `/unable to authenticate data/`.
- **Verification:** `pnpm test:scripts` (54/54), `pnpm typecheck`, `pnpm lint`, `eslint --max-warnings=0`, and `prettier --check` all pass on Node `v26.14.0`.
