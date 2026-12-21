# Pool ceiling load-test tooling (issue #296)

Tooling to observe whether `DATABASE_POOL_MAX` (app-side, default 10) or PgBouncer's
`DEFAULT_POOL_SIZE` (20) saturates first under concurrent load — the question issue #296
says can't be answered by reading code alone. **This directory builds the tooling and
records one exploratory run against the dev stack. It does not pick a final production
pool size** — that needs a real concurrency target and a production-like data volume,
both future work. See `docs/specs/pool-load-test-tooling.md`.

## What "concurrent tenants" means here (read this first)

The k6 script models load as N concurrent virtual users, each issuing authenticated GET
traffic. It does **not** use N distinct per-tenant Zitadel tokens. Why: in this dev stack,
`NODE_ENV !== "production"` forces every valid JWT's `tenantId` to `env.DEV_TENANT_ID`
regardless of which Zitadel org signed it (`packages/auth/src/jwks.ts`) — there is no
per-request tenant override. Building real multi-org Zitadel provisioning just to get
distinct tokens would be a new feature, not load-test tooling (see
`docs/specs/pool-load-test-tooling.md` §B for the decision).

**Consequence:** this measures genuine DB/connection-pool contention under concurrent
request volume (the actual #296 question) — it does **not** exercise per-tenant RLS
query-path differences, since every request lands on the same dev tenant. If a future
sizing decision needs that fidelity, it needs real per-tenant provisioning first.

**Write traffic and per-tenant tokens:** `mixed-write.js` does use one token per tenant; see "Write-path run" at the end.

## Prerequisites

- `docker compose up -d` running (at minimum `postgres`, `pgbouncer`, `ow-backend`; add
  `ow-worker` if also running the backlog scenario).
- Docker available to run `grafana/k6` (no pnpm devDep added — see the spec's invariant on
  keeping load-test tooling out of the JS workspace/lockfile).
- Zitadel bootstrapped (`ZITADEL_KEY_JSON` present in `.env.local` — the same credential
  `pnpm bootstrap`/`scripts/setup-dev-auth.ts` already sets up).

## 1. Mint a token

```bash
TOKEN=$(node scripts/load-test/get-dev-token.mjs)
```

## 2. Run the k6 script

```bash
docker run --rm -i --network host \
  -e TOKEN -e BASE_URL="http://localhost:3000" \
  -e TENANTS=20 -e RPS_PER_TENANT=5 -e DURATION=5m \
  -v "$(pwd)/scripts/load-test:/scripts" \
  grafana/k6 run /scripts/pool-ceiling.js
```

`TENANTS=20 RPS_PER_TENANT=5 DURATION=5m` is the **provisional placeholder target** —
not a product requirement. Adjust once a real concurrency number exists.

`--network host` only works on Linux; on macOS/OrbStack, use
`-e BASE_URL="http://host.docker.internal:3000"` instead (or run k6 directly if you have
it installed locally, pointing at `localhost:3000`).

## 3. Capture pool state during the run (in separate terminals, while step 2 runs)

**Postgres connection count**, polled every few seconds:

```bash
watch -n 3 'docker compose exec -T postgres psql -U platform -d platform -c \
  "SELECT application_name, state, count(*) FROM pg_stat_activity GROUP BY 1,2 ORDER BY 1,2;"'
```

**PgBouncer pool state**, polled every few seconds:

```bash
watch -n 3 'docker compose exec -T pgbouncer psql -h localhost -p 5432 -U platform pgbouncer -c "SHOW POOLS;"'
```

Note which ceiling (app-side `DATABASE_POOL_MAX=10` × number of app processes, or
PgBouncer's `DEFAULT_POOL_SIZE=20`) is reached first — that's the actual bottleneck, not
necessarily the one that's easiest to bump.

## 4. Optional: worker-poller backlog scenario

`ow-worker` and `ow-backend` share the same PgBouncer pool budget. To see whether worker
contention measurably degrades API latency (or vice versa), inject synthetic backlog
before/during the k6 run:

```bash
./scripts/load-test/inject-outbox-backlog.sh 5000     # insert 5,000 synthetic rows
# ... run the k6 script from step 2 concurrently ...
./scripts/load-test/inject-outbox-backlog.sh --cleanup  # remove exactly those rows
```

**Note on outbox-poller behavior with synthetic rows:** the outbox-poller reads events
where `deliveredAt IS NULL` and marks them delivered as it processes them. The synthetic
`loadtest.synthetic_backlog` event type has no registered automation handler, so the
poller marks these rows delivered immediately without doing any real work — the backlog
will drain in seconds under a running `ow-worker`, providing less sustained pool pressure
than a real handler backlog would. This is still useful for observing peak pool contention
at the moment the poller batch runs, but don't expect it to hold the worker under load for
the full k6 duration. If sustained worker pressure is needed, pause `ow-worker` before
injecting, then start it once the k6 run is underway.

## 5. Write up the results

Write it as `docs/load-test-results/YYYY-MM-DD-<slug>.md` (copy the previous run once one exists) and
record: p50/p95 latency, max observed connections per process, which pool ceiling
saturated first, and the exact load profile used. State the provisional-target and
dev-scale-data caveats in the first paragraph — this is a baseline for the next person to
build on, not a sizing recommendation.

## Write-path run (#1019)

`mixed-write.js` drives reads plus the three writes `pool-ceiling.js` does not: ticket **create**,
**transition** and **comment**, across several tenants. The default load is the placeholder the owner
recorded on #1019 (2026-12-09): 20 tenants, about 100 requests per second in all, 60% reads, 25% creates,
10% transitions, 5% comments. It is not a requirement. **Numbers from a laptop or the local stack only
prove the tooling works. Pass `RUN_LABEL` and say which it was.**

It also differs from `pool-ceiling.js` in tenancy: it uses one token **per tenant**, so each tenant is a
real tenant and row-level security is exercised per tenant. That needs an issuer that can mint tokens for
tenants you create, so the recipe below runs a throwaway API against a mock issuer instead of the dev stack.

**Everything here writes. Use a database, Redis and API that you will throw away**, never the dev stack's
(`docker compose up`) and never one a person or customer uses.

### Recipe

1. **A scratch Postgres and Redis**, with the migrations applied to a new database (for example `load_write`).
2. **Tenants** (writes to that database; there is no cleanup mode, drop the database afterwards):

   ```bash
   LOAD_TEST_ALLOW_WRITE=yes PSQL="docker exec -i <postgres-container> psql -U platform -d load_write -v ON_ERROR_STOP=1" \
     scripts/load-test/provision-tenants.sh 20 > "$WORK/tenants.txt"
   ```

3. **The mock issuer**: signs one token per tenant, serves the public key, and keeps running. The key lives only in
   its memory.

   ```bash
   node scripts/load-test/mock-issuer.mjs --tenants "$WORK/tenants.txt" --out "$WORK/tokens.txt" &
   ```

4. **The API**, pointing at the throwaway database and at the issuer. Four settings matter:
   - `ZITADEL_URL=http://127.0.0.1:8099` (the issuer) and `ZITADEL_AUDIENCE=platform-api`;
   - `DEV_TENANT_ID` **unset**, otherwise every token lands in that one tenant;
   - `NODE_ENV` not `production`;
   - `TRUST_PROXY=true`. The per-IP limit (500 a minute, fixed in code) otherwise sees one address for all
     tenants and answers 429 within seconds. The script gives each tenant its own `X-Forwarded-For`.

   Leave `RATE_LIMIT_TENANT_PER_MIN` at its default: 5 requests a second per tenant is 300 a minute, under 600.
   Start `ow-worker` too, against the same database, if you want to read outbox lag.

5. **Run k6** (`--network host` is Linux only; on macOS use `host.docker.internal`, as in step 2 of the first run):

   ```bash
   docker run --rm -i --network host \
     -e BASE_URL=http://127.0.0.1:3000 -e TOKENS_FILE=/data/tokens.txt \
     -e RUN_LABEL=local-tooling-validation -e RATE=100 -e DURATION=5m -e SEED_TICKETS=200 \
     -e SUMMARY_FILE=/data/summary.json \
     -v "$(pwd)/scripts/load-test:/scripts" -v "$WORK:/data" \
     grafana/k6 run /scripts/mixed-write.js
   ```

   `setup()` installs the helpdesk module for any tenant without it and seeds `SEED_TICKETS` tickets per tenant
   (an empty table hides index and listing costs; use thousands for a real run). Other knobs: `MIX_READ`,
   `MIX_CREATE`, `MIX_TRANSITION`, `MIX_COMMENT` (add up to 100), `SETUP_TIMEOUT`.

### What passes

The thresholds are the criteria recorded on #1019, and k6 exits non-zero if one fails: under 1% errors (429s
are not errors, but they are counted and reported, and a run with any is limiter-bound), p95 under 500 ms for
reads and under 1 s for creates, transitions and comments.

Two criteria k6 cannot see, so read them after the run, as in steps 3 and 4 above:

- **No pool-wait queue:** `SHOW POOLS` on PgBouncer (`cl_waiting` stays 0), and `pg_stat_activity` against
  `DATABASE_POOL_MAX` times the number of API processes.
- **Outbox lag back to zero within a few minutes of the run ending:**
  `SELECT count(*) FROM outbox_events WHERE delivered_at IS NULL;` with `ow-worker` running.
  Also watch Redis `used_memory` against `maxmemory` (the queue/state Redis is `noeviction`).

### What it does not tell you

- Transitions are `open` to `in_progress` only, once per ticket. When the seeded tickets run out, the script
  creates a ticket first (a separate `create_for_transition` request) so the transition still has something to move.
- The tickets are unassigned. `assignedTo` must name a real tenant member, which needs Zitadel's user list.
- It goes through the internal routes with a JWT. The partner API (`/api/v1`) needs Zitadel as well (an
  acting-person token and the org's user list), so it is not covered.
