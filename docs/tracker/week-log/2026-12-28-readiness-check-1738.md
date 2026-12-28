# 2026-12-28: API readiness check (#1738)

- `GET /ready` probes Postgres and the queue Redis with a two-second limit; callers share one probe per dependency.
- It sits ahead of the rate limiter. `/health` stays the liveness and container health check.
