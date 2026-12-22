# 2026-12-21 — write-path load test: tooling validation (#1019)

**This is not a capacity result.** It shows that `scripts/load-test/mixed-write.js` works and what its
first run looked like. The numbers come from one laptop running the API as a single `tsx` Node process,
Postgres, Redis, the worker and k6 all on the same machine, with the helpdesk module's seed workflow.
Nothing here is a basis for sizing `DATABASE_POOL_MAX` or a server. Run label: `local-tooling-validation`.

## Load

The placeholder target the owner recorded on #1019 (2026-12-09): 20 tenants, 100 requests per second in
all, 60% reads / 25% creates / 10% transitions / 5% comments, 60 seconds, 200 seeded tickets per tenant.
Each tenant had its own token (so its own tenant id) and its own `X-Forwarded-For`; rate limits were left at
their defaults and none was hit.

## What the run showed

|            | requests |    p50 |    p95 | owner's threshold (p95) |
| ---------- | -------: | -----: | -----: | ----------------------- |
| read       |    2,495 |  3.7 s |  7.1 s | 500 ms                  |
| create     |    1,019 |  9.2 s | 12.9 s | 1 s                     |
| transition |      398 |  3.8 s |  7.1 s | 1 s                     |
| comment    |      183 | 10.6 s | 13.8 s | 1 s                     |

- **Errors: 0%, rate limited: 0.** Every write landed (tickets and workflow events counted in the database after the run).
- **The machine could not offer the target.** k6 reached its 400-VU ceiling and dropped 1,906 of 6,001 scheduled iterations, so the API
  completed about 22 iterations a second, not 100. Latency was queueing in one Node process on a laptop, not a measure of the database.
- At 20 requests per second, 20 seconds, the same script passed: read p95 42 ms, create p95 134 ms, transition p95 68 ms, comment p95 93 ms.

## Outbox

The run wrote 25,678 `outbox_events` rows. With no worker running, all stayed undelivered. With one worker
started afterwards, the backlog fell by roughly 20 to 30 events a second (24,854 at the first sample, 22,628 about two minutes later).
At the placeholder target the writes alone produce well over that (a create is two events, a comment one,
a transition one), so on this machine the worker would not have caught up "within a few minutes". That is one
observation on a laptop; it is the number to look at first on a production-like box.

## Found while building it

- Outside production the API forces every token into `DEV_TENANT_ID` when it is set; with it unset the tenant comes from the token's org claim.
  That is what makes a token per tenant possible (`mock-issuer.mjs`).
- The per-IP limiter is 500 a minute, fixed in code, and ignores `X-Forwarded-For` unless `TRUST_PROXY` is set. Without it, all simulated
  tenants share one address and 429 within seconds. The recipe sets `TRUST_PROXY=true`.
- The internal `/entities` routes refuse API keys by design (JWT only). The partner API takes keys but also needs Zitadel
  (an acting-person token, and the org's users for `assignedTo`), so it is not covered by this script.
- A stale `dist/` of `@platform/teams` and `@platform/scheduler` stopped the API starting from a checkout until the packages were rebuilt.

## Still open

A real run needs the production-like box the owner's decision waits for (the hosted instance, early 2027), thousands of seeded tickets per tenant, and a
real scale target in place of the placeholder. #296 and #4 hang on the same input.
