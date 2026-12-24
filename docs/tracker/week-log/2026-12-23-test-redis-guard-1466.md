## 2026-12-23 — the test suites refuse a Redis on another machine (#1466)

**Session type:** Bug fix
**PR:** the one that closes #1466
**Branch:** `fix/PLAT-1466-test-redis-guard`

- From the review of #1453 (G-1, G-2). Since #1426 a `REDIS_URL` set in the shell wins, and
  `superset-cache-flush.isolation.test.ts` runs `FLUSHDB` on DBs 13 and 14 of it. The `apps/api` and
  `apps/worker` vitest configs now refuse a host other than `localhost`, `127.0.0.1` or `[::1]` unless
  `ALLOW_REMOTE_TEST_REDIS=1` is set. Turbo passes that variable to `test`, `test:isolation` and `test:e2e`.
- A globalSetup checks that Redis answers `PING`, so a wrong port gives one message instead
  of an ioredis error per test. It is skipped when vitest's file filters select no file under `tests/`,
  so filtered unit-only runs such as CI's architecture guards still need no Redis. Another server on that port fails
  the check; over `rediss://` it only connects.
- Error messages show only scheme, host, port and db: no user name, password or query (ioredis also
  reads `?password=`). A backslash in
  `REDIS_URL` is refused, because `URL` and ioredis read the host differently around it.
- The shared code is `scripts/lib/test-redis.ts`, tested by `pnpm test:scripts`.
- Not in this change: S-1 (the pretest guard still wants the dev stack's Redis) and S-2 (file names).
- Follow-up, not in this change: `SUPERSET_REDIS_URL` is not pinned in the worker's test env.
