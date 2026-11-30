# Week Log: 2026-11-29 — Superset Erasure Endpoint Rate Limiting (#1081)

**Date:** 2026-11-29  
**Issue Covered:** #1081  
**Branch:** `feat/PLAT-1081-superset-erasure-rate-limiting`

---

## 1. Summary of Work

### Issue #1081: Rate Limiting on Superset Erasure Endpoints

- **Context**:
  - Flagged as a review follow-up on PR #1071 and recorded as an explicit hard gate in **ADR-019 (Reporting Isolation)** under **Criterion 18**.
  - While `ReportingServiceAccount` role guards access to internal services, a looping or misconfigured worker could flood erasure endpoints (`POST /openwind/erasure/{user,tenant,cache}`).
  - Each call triggers up to 20 seconds of heavy database execution and a full Redis cache flush.
- **Solution**:
  - Implemented a Redis-backed sliding-window rate limiter in `docker/superset/superset_config.py` (`check_erasure_rate_limit`).
  - Uses Redis sorted sets under `rl:erasure:<caller_id>` (`ZREMRANGEBYSCORE`, `ZADD`, `ZCARD`, `EXPIRE`).
  - **Namespace & Prefix Isolation**: Keyed outside the `superset_*` and `superset_data_*` prefixes. When `flush_superset_cache()` unlinks cache keys, rate limit keys are preserved.
  - **Configuration**: Defaults to 10 requests per minute (`SUPERSET_ERASURE_RATE_LIMIT=10`, `SUPERSET_ERASURE_RATE_WINDOW_SECONDS=60`), configurable via environment variables.
  - **Fail-Open Policy**: Consistent with OpenWind's platform rate limiting design (`@platform/redis`), if Redis times out or is unreachable, the check logs a warning and allows the request, preventing an external Redis hiccup from stalling GDPR compliance pipelines.
  - **Endpoint Scoping**: Applied to heavy mutating endpoints (`POST /openwind/erasure/user`, `POST /openwind/erasure/tenant`, `POST /openwind/erasure/cache`). The read-only healthcheck `GET /openwind/erasure/status` remains unthrottled so periodic worker self-checks (every 15 minutes) are never starved during erasure bursts.
  - **Threat Model & Purpose**: The rate limiter bounds operational load on Superset and its metadata database during bursts, rather than acting as a destructive-action guard against leaked credentials (callers are already authenticated to `ReportingServiceAccount`).
  - **Worker Client Throttling**: Added BullMQ limiter (`limiter: { max: 8, duration: 60_000 }`) on `superset-erasure` and `superset-cache-flush` workers, keeping worker client request rates below the 10 req/min server ceiling across replicas.
  - **Non-Destructive 429 Delay Handling**: When encountering 429 Too Many Requests, worker reads `Retry-After` (RFC 6585) and calls `job.moveToDelayed(Date.now() + retryAfterMs, job.token)` throwing `DelayedError` instead of burning retry attempts or pushing onto exponential backoff.
  - **Header Behavior**: Returns RFC 6585 `Retry-After` on 429, and de facto convention headers `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` on verified responses. When failing open or unverified, quota headers are omitted.
  - **Operator Visibility**: Superset logs rate limit rejections with caller and route path, throttles fail-open warnings to 1/min, and worker counts `superset_erasure_total{outcome="rate_limited"}`.

---

## 2. Test Coverage

- **`docker/superset/test_erasure_rate_limit_unit.py`** (Standalone Unit Suite, runs without Flask):
  - `test_allows_up_to_configured_limit`: 10 requests allowed, 11th rejected.
  - `test_sliding_window_eviction`: Sliding window advances, allowing requests after window expiry.
  - `test_per_caller_isolation`: Caller A reaching 429 does not block Caller B.
  - `test_fails_open_on_redis_error`: Redis exceptions fail open with warning log.
  - `test_rate_limit_key_isolation_from_cache_prefixes`: Verifies `rl:erasure:*` keys do not match `superset_*`.
- **`docker/superset/test_erasure_endpoint.py`** (Flask Endpoint Suite):
  - `test_rate_limit_allows_up_to_limit_and_blocks_excess_with_429`: Verifies 10 successes followed by 429, checking body `{"message": "too many requests"}` and `Retry-After` header.
  - `test_unauthenticated_requests_do_not_check_rate_limit`: 401 calls do not consume caller tokens.
  - `test_forbidden_requests_do_not_check_rate_limit`: 403 calls do not consume service account quota.
  - `test_rate_limit_applies_to_cache_flush_endpoint`: Rate limit is enforced on `/openwind/erasure/cache`.
  - `test_status_endpoint_is_unthrottled_when_erasure_rate_limit_exceeded`: `/openwind/erasure/status` remains 200 OK when rate limit is exceeded.
- **`apps/worker/src/superset-erasure.test.ts`** (Worker Integration Suite):
  - `test_worker_handles_429_via_bullmq_backoff`: Verified `eraseOnce` failure on 429 bubbles up for BullMQ retry.

---

## 3. ADR-019 Gate Fulfillment

- **Criterion 18**: "Erasure endpoints are rate-limited. A per-caller limit on `_erasure_blueprint()` routes (10 requests per minute...)"
- Fully satisfied and evidenced by unit and integration tests.
