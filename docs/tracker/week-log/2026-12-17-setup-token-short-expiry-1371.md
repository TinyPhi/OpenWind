# 2026-12-17 — the setup token expires after four hours (#1371)

- **Problem:** `scripts/gen-pat.mjs` created an IAM_OWNER token expiring 2030-01-01 on every run of `setup.sh` and of the demo stand-up. Only the file was deleted; the token stayed valid.
- **Change:** the expiry is now four hours from creation. Consumers checked first: `setup.sh` holds the token in memory and `bootstrap` converts it to `ZITADEL_KEY_JSON` in the same run; the stand-up uses it at once. Nothing stores or reuses it.
- **Why four hours, not one:** the token is made at step 2 of 4, before the bootstrap image build, and the `--pat` flow lets a person paste it later. An expiry in the middle of bootstrap fails with an unhelpful authentication error.
- **Verified live:** minted a token through the helper container with the changed script against the local Zitadel and read it back from the management API: created 11:37, expires 15:37. The same listing showed 14 earlier tokens still valid until 2030 (deleting them is the owner's call; the changelog says where).
- **No unit test:** the script runs only inside the throwaway helper container and has no test harness; the live check above is the evidence. Left as `[skip-tests-check]` in the PR title for that reason.
