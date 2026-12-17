# 2026-12-10 — automation transitions retry a row lock (#1347)

Owner decision A on #1347 (retry), plus leaving a surviving lock failure out of the circuit-breaker count.

- **Built:** `transitionWithLockRetry` in the transition action (3 retries at 0.2, 0.4 and 0.8 s, each in a savepoint), and `isTransitionLocked` so the executor does not call `recordFailure` for it. Matched by error code, not by class, so `automation-engine` needs no new import of the error type.
- **A trap worth keeping:** Postgres aborts the surrounding transaction once the `NOWAIT` lock fails, so a plain retry loop would fail every time with "current transaction is aborted". The savepoint per attempt is what makes the retry work; a unit test checks each attempt gets its own.
- **Tests:** unit (success, retry then success, savepoint per attempt, give up after the last retry, other errors not retried, the delay) and executor (a lock collision does not touch the breaker and the run is still recorded as failed; another error still does). Real database: a held field edit that commits after 0.3 s lets the automation finish (instance moves to done, run `success`); one held for 2.5 s makes the run `failed`, leaves the instance open and leaves the circuit key unset. With the delays set to none the first test fails (instance stays open).
- **Cost:** the pauses keep the rule's transaction, and the dedup advisory lock when there is one, open for up to 1.4 s on a collision.
- **Not changed:** the API path (409 with `Retry-After`) and the SLA breacher.
