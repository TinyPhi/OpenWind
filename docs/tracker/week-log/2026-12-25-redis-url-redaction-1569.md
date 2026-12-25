## 2026-12-25 — the test Redis guard no longer shows a password written without `//` (#1569)

**Session type:** Bug fix
**PR:** the one that closes #1569
**Branch:** `fix/PLAT-1569-redis-url-redaction`

### Done

- Follow-up to #1466. `REDIS_URL=redis:pw@host:6379` (no `//`) was printed with its password in the refusal message, because
  `URL` reads everything after the scheme as the path. A URL without a host is now refused and not shown,
  and a path that is not a db number is left out.
- The same for a password with a `/`, `?` or `#` that is not encoded (`redis://pw#x@host`): `URL` reads its
  start as the host. An `@` after the host is now refused, with a message that says how to encode it.
- `superset-cache-flush.isolation.test.ts` checks the host itself before its `FLUSHDB` (#1467 review, S-2).
- The reachability error quotes the reply to `PING`, such as `-DENIED` from a Redis in protected mode
  (#1467 re-review, S-1). `docs/local-setup.md` says that `rediss://` is only checked for a connection (S-2).

### Verification

- `scripts/lib/test-redis.test.ts`: 58 pass; the cases for the leaks and the quoted reply fail on the old code.
- Checked by hand, not by an automated test: the flush test, run under a config without the guard and with a remote host, stops before it connects.
