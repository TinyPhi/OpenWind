# 2026-12-09 — CI: the test shards passed `--passWithNoTests` twice for apps/api

The sharded test job (#1309) runs `turbo run test -- --shard=i/3 --passWithNoTests`. `apps/api`'s own `test` script was already `vitest run --passWithNoTests`, so vitest received the flag twice and refused to start: `Expected a single value for option "--passWithNoTests", received [true, true]`. Every `Tests (n)` shard failed on every PR and on `main`.

I had listed the one package whose script carried the flag when checking the shard flag, and did not connect it to the duplicate. Reproduced locally in both directions (the script plus the flag fails, the plain script plus the flag passes).

Fix: `apps/api`'s `test` script is `vitest run`. The flag is supplied by CI, and `apps/api` has files in every shard, so it never needs it. `test:isolation` and `test:e2e` keep theirs: CI does not add the flag to them.
