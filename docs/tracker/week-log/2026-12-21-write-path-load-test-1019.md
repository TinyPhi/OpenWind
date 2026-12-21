# 2026-12-21 — write-path load test tooling (#1019)

- **Built:** `scripts/load-test/mixed-write.js` (k6: reads plus ticket create, transition and comment across N tenants, with the owner's placeholder target and pass criteria as thresholds), `provision-tenants.sh` (tenants in a throwaway database), `mock-issuer.mjs` (one signed token per tenant, so each is a real tenant), and a "Write-path run" recipe in `scripts/load-test/README.md`.
- **Validated locally, labelled as such:** 20 req/s for 20 s passes; 100 req/s for 60 s on one laptop saturates a single API process (0% errors, p95 7 to 14 s, 1,906 iterations dropped). Details and the outbox drain rate (roughly 20 to 30 events a second) in `docs/load-test-results/2026-12-21-write-path-tooling-validation.md`. Not a capacity result.
- **Left parked, as the owner decided on 2026-12-09:** real numbers need the production-like box and a real scale target. This only removes "the tool does not exist" from the way.
- **Not covered:** the partner API (needs Zitadel), assigned tickets (needs the org's user list), PgBouncer (the throwaway API connected to Postgres directly, so `SHOW POOLS` was not read).
