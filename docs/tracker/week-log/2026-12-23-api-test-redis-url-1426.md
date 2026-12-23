## 2026-12-23 — tests use the Redis they are pointed at (#1426)

**Session type:** Bug fix
**PR:** the one that closes #1426
**Branch:** `fix/PLAT-1426-api-test-redis-url`

- The vitest configs of `apps/api` and `apps/worker` fixed `REDIS_URL` to `localhost:6379`. A value
  already set now wins, as it does for `DATABASE_URL`. `REDIS_CACHE_URL` follows it, so a value in
  `.env.local` cannot send cache keys to another Redis.
- Turbo did not list `REDIS_URL` for `test:isolation`, so `pnpm test:isolation` hid it from the tests.
- The worker is included because its isolation tests use a real Redis too. The other packages keep the
  fixed value.
