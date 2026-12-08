# Superset erasure requests: a durable record of what Superset still owes

> The Superset erasure monitoring reads `admin_audit_log`, which a daily sweep trims to 90 days, so an
> erasure that is still open at day 90 silently leaves the monitoring and the evidence goes with it.
> This spec moves "what Superset still owes" into a table of its own, and keeps it out of that sweep.

status: PR 1 (expand, #1213) merged; PR 2 (switch, #1217) built
created: 2026-12-01
issue: #1212 (finding), builds on #728, #1138, #1141, #1195

---

## §G Goal

- An erasure that Superset owes is recorded in `superset_erasure_requests` from the moment the platform
  erases the person or the tenant until Superset has finished, so `SupersetErasurePending7d`,
  `SupersetErasurePending25d` and the 30-day breach keep working for as long as it is open, not for 90 days.
- The request is written in the **same transaction** as the platform erasure, so "the platform erased them but
  nothing records that Superset owes it" cannot happen (the gap #1138's sweep patched from the outside).
- When Superset has finished, the row keeps that fact (when, and the counts) and **no identifier**.

## §C Constraints

| Constraint                                  | Value                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not the audit log                           | `admin_audit_log` stays what it is: append-only, 90-day detail retention (`access-log-retention.ts`, migration 0158). The `deleted`, `purge.completed`, `superset_erasure.*` audit rows keep being written, as the trail. This table is the working state, not the evidence of record.                                                                                                                                                   |
| Personal data                               | A user request holds the Zitadel user id (`subject`) because the worker needs it to retry. It holds it **only while open**. Closing nulls `subject` and `subject_hash`, so a closed row identifies nobody.                                                                                                                                                                                                                               |
| Owed only when Superset could hold the data | A request is written when the mode is `full`, or `cache-only` with no fresh self-check (unverified). Never when Superset is off, or confirmed Stage 2 off, or for a user who was not a member: those owe nothing, and a row would hold a user id for no purpose.                                                                                                                                                                         |
| Survives a tenant purge                     | A purged tenant's Superset erasure is exactly what the table records, so it is an **exempt** table in `ERASURE_EXEMPT_TABLES` (reason: kept until Superset finishes, identifier-free once closed).                                                                                                                                                                                                                                       |
| Not scrubbed by per-user erasure            | `superset_erasure_requests.subject` is the erased user's own id, kept until Superset has erased them. It does not match the per-user erasure guard's naming pattern, so there is no inventory entry to add; the exception is written down in migration 0170 and here. Adding it to `USER_REFERENCE_COLUMNS_EXEMPT` would also require an entry in the data-export exclusions (`entity-engine`), for a column the guard does not look at. |
| Tenant isolation                            | Row-level security on `tenant_id` (ADR-001), `NULLIF` form (#1188). `app_user` gets SELECT, INSERT, **no DELETE**, and UPDATE only on the columns a request's life changes (not `tenant_id`, `kind`, `requested_at`, `created_at`), so code in a tenant's context cannot rewrite when the debt began.                                                                                                                                    |
| Expand, then switch                         | PR 1 adds the table, a backfill, and the writers and closers, while the sweep still reads the audit log. PR 2 switches the sweep to the table and deletes the audit-sibling machinery. Each is safe to run on its own.                                                                                                                                                                                                                   |

## §I Interfaces

```
superset_erasure_requests
  id            uuid PK default gen_random_uuid()
  tenant_id     uuid NOT NULL                               -- no foreign key, like admin_audit_log: deleting a sandbox tenant row must not be blocked by what it still owes
  kind          text NOT NULL CHECK (kind IN ('user','tenant'))
  subject       text                                        -- Zitadel user id; kind='user' only; NULL once closed
  subject_hash  uuid                                        -- auditResourceId(subject); NULL once closed (kind='tenant': NULL)
  requested_at  timestamptz NOT NULL                        -- when the platform erased them: the 30-day clock starts here
  renewed_at    timestamptz                                 -- the latest time the same erasure was asked for again while still owed; NULL if never
  state         text NOT NULL DEFAULT 'open' CHECK (state IN ('open','failed','completed'))
  breached_at   timestamptz                                 -- first sweep that found it open past 30 days
  failed_at     timestamptz                                 -- the job spent its retries
  completed_at  timestamptz
  summary       jsonb                                       -- counts only (matched, deleted rows ...), no identifiers
  created_at    timestamptz NOT NULL DEFAULT now()
  updated_at    timestamptz NOT NULL DEFAULT now()
  CHECK (kind = 'user' OR (subject IS NULL AND subject_hash IS NULL))
  CHECK (state = 'completed' OR kind = 'tenant' OR (subject IS NOT NULL AND subject_hash IS NOT NULL))
  CHECK (state <> 'completed' OR (subject IS NULL AND subject_hash IS NULL))
  -- at most one non-completed request per subject (user) or per tenant
  UNIQUE INDEX (tenant_id, kind, subject_hash) NULLS NOT DISTINCT WHERE state <> 'completed'
  INDEX (tenant_id, requested_at) WHERE state <> 'completed'        -- what the sweep reads
```

`@platform/db` helpers (all take a tenant-context transaction):

- `openSupersetErasureRequest(tx, { tenantId, kind, subject?, subjectHash?, requestedAt })`: insert; on a conflict
  with an existing non-completed request, keep it (and its earlier `requested_at` and `breached_at`), and reopen
  it if it had `failed`.
- `closeSupersetErasureRequests(tx, { tenantId, kind, subjectHash?, completedAt, summary })`: see R3.
- `failSupersetErasureRequest(tx, { tenantId, target, failedAt })`: update only, returns how many it marked; see R4.

`@platform/redis`: `supersetErasureOwed(mode, verified)`, the one place that says when a request is owed.

## §R Requirements

### PR 1 -- expand

**R1 -- a user erasure writes its request atomically.** In `DELETE /users/:userId`, inside the transaction that
erases the user and writes the `deleted` audit row, a request is opened when the person was a member of the tenant
and a request is owed (the mode is decided before the transaction, as `eraseUserInSuperset` does).

- ✓ the request exists after the transaction commits, and not if it rolls back
- ✓ not a member: no request. Mode `off`, or `cache-only` confirmed by Superset: no request.
- ✓ erasing the same person again while a request is open keeps the earlier `requested_at` (the 30-day clock does not restart) and stamps `renewed_at`; one that had `failed` is reopened

**R2 -- a tenant purge writes its request atomically.** The `purge.completed` audit write and a `tenant` request
are one transaction, with the same owed rule. A retry of a purge that already committed (status `purged`) opens the
request again, idempotently, before it queues the erasure, so a purge whose first run ran while Superset was off, or before
requests existed, still records the debt.

- ✓ a retry of the purge job does not add a second request
- ✓ the request is opened before the erasure is queued, and also when the purge then fails for an unconfirmed Superset

**R3 -- the worker closes what it finished.** When the erasure job completes, in the transaction that writes
`superset_erasure.completed`:

- a `user` job closes every non-completed request for that tenant and subject whose `coalesce(renewed_at, requested_at)` is not after the time Superset finished (`erasedAt`, stored on the job with its result, so a retry after a failed audit write uses the original time, not the time of the retry);
- a `tenant` job closes the tenant's request **and** every non-completed `user` request of that tenant (a finished tenant
  erasure removes all of the tenant's Superset accounts), under the same time rule;
- closing sets `state = completed`, `completed_at`, `summary` (counts), and nulls `subject` and `subject_hash`.
- ✓ a request made, or asked for again, after Superset finished stays open (a re-erasure of the same person after they were re-invited, even while the first job was still running)
- ✓ the audit row and the closing are one transaction: a closed request always has its `superset_erasure.completed` trail row
- ✓ a closed row holds no identifier

**R4 -- a job that spent its retries marks the request failed**, in the same transaction as the `superset_erasure.failed` audit row.
`state = failed`, `failed_at` (the first is kept); it is **not** re-queued by the sweep and still counts in the gauges.
It never creates a row: a completed request holds no identifier, so a late failure of a duplicate job could not tell
that the person's debt is already paid and would put their id back. An erasure queued before requests existed is
covered by the backfill (R5). A failure with no open request logs a warning. A later completion closes a failed request.

**R5 -- backfill.** A migration opens a request for every erasure the audit-based sweep sees today and nobody has
finished: a `deleted` user row with `metadata.wasMember = true` and a `purge.completed` tenant row, each with no later
`superset_erasure.completed` for the same resource (and, for a user, none for the tenant). State `failed` where a terminal
`superset_erasure.failed` follows; `breached_at` from a `superset_erasure.breached` marker. It runs only on a deployment that
has used Superset (any `superset_erasure.*` or `reporting.*` audit row), so one that never had it does not gain rows that
hold user ids for nothing. Idempotent.

**R6 -- guards.** `superset_erasure_requests` is in `ERASURE_EXEMPT_TABLES` with its reason, and the purge fixture seeds
one tenant-kind row (no user id, so the per-user erasure checks on the fixture user stay clean). The coverage guards pass.
The `subject` column needs no `USER_REFERENCE_COLUMNS_EXEMPT` entry (see §C).

### PR 2 -- switch

**R7 -- the sweep reads the table.** The reconcile sweep reads non-completed requests per tenant, oldest first, with no
look-back window: `open` ones to re-queue (using the subject on the row), `failed` ones to count and never re-queue. The
30-day breach sets `breached_at` and still writes the `superset_erasure.breached` audit row as the trail, in one
transaction, once. The gauges, the snapshot and the alerts keep their names.

- ✓ an erasure open at day 91, 200, 400 keeps being listed, aged, alerted and retried until it completes
- ✓ the audit-sibling SQL (completed, failed and breached siblings, the time ordering, `MONITOR_WINDOW_DAYS`) is deleted
- ✓ two overlapping sweeps write one breach audit row (only the sweep that stamps `breached_at` writes it)

**R9 -- the confirmed-off close.** When Superset itself reports Stage 2 off (a fresh self-check whose outcome is `ok` and
whose `stage2` is false, with this service in `cache-only`), the sweep closes, in every tenant, the requests that are
`open`, were **opened while Superset's state was unverified** (`opened_unverified`, migration 0172) and were made, or
asked for again, at least 5 minutes before the check; it clears their user ids and counts `outcome="not_owed"`.
`stage2` is `bool(SUPERSET_OAUTH_CLIENT_ID)` on Superset's side: a present-tense switch that says nothing about accounts
that already exist. So the close never touches a request opened in mode `full` (Superset really held the account), a
`failed` one, one made by the backfill, or anything under the operator's `SUPERSET_DEPLOYMENT=off`; those need the
abandon statement (R11), a decision. `opened_unverified` is set by the user route and the tenant purge, and one ask in
mode `full` clears it for good; so does a failed request being asked for again (a job already ran against Superset), and so does a sweep in mode `full` (Superset is expected to hold accounts and the sweep re-queues against it). The 5-minute margin covers the check stamping its time after it has asked Superset, and
the API and the worker having different clocks.

- ✓ a request opened in mode full, a failed one and a backfilled one survive a confirmed-off sweep
- ✓ a request made after the check, or inside the margin before it, stays
- ✓ a request that a full-mode sweep re-queued, or a failed one that was asked for again, is no longer closable
- ✓ a check that is not `ok`, has no answer about Stage 2, is stale or says Stage 2 is on closes nothing
- ✓ a failing close fails that tenant's sweep, so its previous snapshot is kept and the request is not reported as closed

**R10 -- unverified requests are visible.** In every mode the sweep reads the table and publishes the snapshot. Before, a sweep
outside mode `full` published nothing, so a request opened while Superset's state was unverified was never aged and the
7-day and 25-day alerts could not fire for an id that was being held. Now only the actions depend on the mode: re-queue in
`full`, the R9 close in a verified `cache-only`.

- ✓ in an unverified `cache-only`, and with `off`, the table is read, the snapshot is published, nothing is queued or closed

**R11 -- the abandon path.** An operator closes one request with the statement in the runbook (database owner): it sets
`state = completed`, clears the id, and records `closedBy: operator` and a reason in `summary`. A test runs the statement
from the runbook text against the real table, so the runbook and the CHECKs cannot drift apart. No audit action or route is
added: the statement is as available as the manual erase it follows, and a platform-admin route can come later if
operators need it.

**R12 -- the close leaves a trail.** Each request the sweep closes this way gets a `superset_erasure.not_owed` audit row
(migration 0172; as the system, the request's resource type, the subject **hash** read before it is cleared, or the tenant
id; metadata: request id, kind, reason, the check's time and outcome), in the same transaction as the close, and the
request's `summary` carries the check time and outcome. A dropped debt can therefore be reconstructed without the user id.

**R8 -- documentation.** The runbook (the lasting record, the 30-day section, the mode table, step 1, the abandon and failed
queries) reads the table and says that closed rows hold no identifier; the claims about visibility beyond 90 days are
corrected; the CHANGELOG and the week-log record it. The release hold in #1217 ends with this PR.

Known follow-up: the two partial indexes on `admin_audit_log` that migration 0169 added for the audit-based sweep are no
longer read by anything. They cost a little on every audit write; a later migration can drop them.

## §V Invariants

- **V1** A completed request holds no `subject` and no `subject_hash` (a CHECK, not only code).
- **V2** There is at most one non-completed request per `(tenant, kind, subject)`; a user and a tenant request never collide.
- **V3** A request is never created for a person who was not a member, or when Superset is off or confirmed Stage 2 off.
- **V4** The audit sweep never deletes a request: it reads and writes a different table, as a different role.
- **V5** Tenant A's role context cannot read, update or close tenant B's requests.
- **V6** Creating, closing and failing a request are idempotent: a retry of a purge job or of an erasure job changes nothing the second time.

## §T Tasks

PR 1: spec; migrations 0170 (table) and 0171 (backfill); Drizzle schema; `@platform/db` helpers; `supersetErasureOwed`;
route, purge, completion and failure wiring; the two guard entries; tests (RLS, the CHECKs and the partial unique index,
atomicity, close semantics, backfill against seeded audit rows, guards); runbook, CHANGELOG, week-log.
PR 2: sweep switch; delete the sibling machinery; tests move to the table; runbook and docs; remove the claims.

## Open items (for the owner)

1. **Closed rows are kept**, indefinitely, with counts and no identifier (a few bytes per erasure). If a retention limit is wanted, say so; nothing here prevents a sweep later.
2. **The "owed" gate** (R1, R2) is deliberate: with Superset off, no row holds a user id. The audit-based sweep also looked at those deletions once Stage 2 came on; this does not, because Superset held no account for them.
3. **The backfill heuristic** (a deployment that has used Superset). A fresh Stage 2 deployment with no reporting or erasure history yet, and a deletion that went unqueued before this change, would be missed. Fresh deployments are covered by R1 from the first deletion.
4. **How long an erased person's id can stay.** While a request is open or failed it holds the person's Zitadel id (the worker needs it to retry), and it survives a tenant purge. Before this change the id left with the audit row at 90 days; now it stays until Superset finishes, so a request that is never completed keeps it. Part 2 must therefore (a) close and null the id of a request whose Superset state is confirmed Stage 2 off (nothing is owed), and (b) alert on, and offer an operator path to abandon, a request that stays open past a stated bound. Until part 2 ships, an operator can close one by hand (runbook).
5. **The backfill does not check that the stored user id hashes to the audited resource id.** The hash is a UUIDv5 that SQL cannot reproduce without an extension that is not guaranteed to be installed. The route writes both from the same `targetUserId`, so they cannot differ in rows it wrote. The gate is deployment-wide, not per tenant: a per-tenant gate would miss tenants whose users reach Superset by sign-in only, which is erasure suppression, the worse error.
6. **Known limits (review of #1213).** (a) A purge retried with no request on record (the tenant was purged before requests existed and before the backfill window) starts its 30-day clock at the retry, so a breach for that tenant can be under-reported; the audit row that would give the true time may already be swept. (b) A job in flight across the deploy has no `erasedAt` and closes up to the time it records; it logs a warning. (c) `requested_at`, `renewed_at` and `erasedAt` come from the API's and the worker's clocks, so the "asked again after Superset finished" rule assumes NTP-synced hosts.
7. **`admin_audit_log` retention is unchanged.** The `superset_erasure.completed` and `.failed` rows are still deleted at 90 days, so the completion evidence a DPO could point to is the closed request (when, counts), not those rows. Whether the audit rows should be kept longer is a separate decision (#1212).
