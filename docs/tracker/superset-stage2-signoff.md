# Superset Stage 2 Gate Sign-Off Record (ADR-019, #728)

**Gate Owner:** `PrabhuVijit` (named 2026-10-19)  
**Tracking Issue:** [#728](https://github.com/TinyPhi/OpenWind/issues/728)  
**Governing ADR:** [ADR-019: Reporting Tenant Isolation](../decisions/ADR-019-reporting-tenant-isolation.md#stage-2-gate-criteria-2026-11)  
**Target Enablement Date:** _TBD — set by Gate Owner_

> Stage 2 (`SUPERSET_OAUTH_CLIENT_ID` set on `superset`, `superset-init`, `backend`, and `worker`)
> MUST remain **off** in every deployment until every criterion below is signed with evidence.

---

## Prerequisite: Production-Configured Environment (Owner Action)

- [ ] Production-configured verification environment provisioned (production compose, OpenBao-delivered secrets, Zitadel, Superset with Stage 2 on; non-production).  
       **Owner:** `PrabhuVijit` · **Target Date:** _TBD_

---

## Criteria Checklist (1–22)

### A. Isolation and Tests

| #   | Criterion                                   | Status                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                         | Checked By    | Date       |
| --- | ------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------- |
| 1   | Security review (OQ-6, GHSA-28jx-36cp-g34h) | ✅ Verified               | Fix `1047f03`; binding signature in `docker/superset/superset_config.py` + migration `0128`; [ADR-019 Decision 2](../decisions/ADR-019-reporting-tenant-isolation.md#decision-2--isolation-is-the-platforms-own-rls-stamped-per-connection)                                                                                                                                                                                      | `PrabhuVijit` | 2026-12-01 |
| 2   | Connection guard (`NullPool`)               | ✅ Verified               | `docker/superset/test_nullpool_guard.py` (#790); required CI job `Superset NullPool guard (built image)` green on PR #1196 pre-squash head `c6926c0e` ([run 46600784192](https://github.com/TinyPhi/OpenWind/actions/runs/46600784192/job/142481248949), squash-merged to `main`)                                                                                                                                                | `PrabhuVijit` | 2026-12-01 |
| 3   | Cross-tenant abuse tests (ST17) in CI       | ⚠️ Verified (advisory CI) | `docker/superset/test_abuse_st17.py` (#1074); green in `Superset erasure (real database, advisory)` on PR #1196 pre-squash head `c6926c0e` ([job 142481248874](https://github.com/TinyPhi/OpenWind/actions/runs/46600784192/job/142481248874), squash-merged to `main`) — `continue-on-error: true`, not yet in `ci-complete`                                                                                                    | `PrabhuVijit` | 2026-12-01 |
| 4   | Erasure, audit & SQL Lab tests in CI        | ⚠️ Verified (advisory CI) | `test_erasure_endpoint.py`, `test_erasure_realdb.py`, `test_audit_mapping.py`, `test_audit_scope.py`, `test_audit_realdb.py`, `test_sqllab_identity.py`, `test_sqllab_count_realdb.py`, `test_secret_checks.py` green on PR #1196 pre-squash head `c6926c0e` ([job 142481248874](https://github.com/TinyPhi/OpenWind/actions/runs/46600784192/job/142481248874), squash-merged to `main`) — advisory (`continue-on-error: true`) | `PrabhuVijit` | 2026-12-01 |
| 5   | Audit rows exist (`reporting.*`)            | ✅ Verified               | `docker/superset/test_audit_realdb.py` (#799) & `docker/superset/test_sqllab_count_realdb.py` (#798)                                                                                                                                                                                                                                                                                                                             | `PrabhuVijit` | 2026-12-01 |

### B. Erasure Runs, Completes, and Can Be Shown to Have Completed

| #   | Criterion                                      | Status                                  | Evidence                                                                                                                                                                                                                                                                                                                                                                                              | Checked By    | Date       |
| --- | ---------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------- |
| 6   | Erasure queued & retried automatically         | ✅ Verified                             | `apps/worker/src/superset-erasure.ts`, `superset-erasure.test.ts`, `apps/worker/src/tenant-purge.test.ts`, `apps/api/src/lib/superset-erasure-queue.ts` (#1031, #1071, #1100, #1101)                                                                                                                                                                                                                  | `PrabhuVijit` | 2026-12-02 |
| 7   | Durable queueing & reconciler                  | ✅ Verified (gate owner to countersign) | `apps/worker/src/superset-erasure-reconcile.ts` reads `superset_erasure_requests` (migration 0170, #1213), which the 90-day audit sweep never trims, so an open request stays listed and retried at any age. `apps/worker/tests/isolation/superset-erasure-reconcile.isolation.test.ts` (#1181, #1218): "keeps a request past day 90 listed and retried", "lists a request at any age, oldest first". | _Pending_     | _Pending_  |
| 8   | 30-day erasure target & pending alerts         | ✅ Verified (gate owner to countersign) | `docs/runbooks/superset-erasure.md`, `SupersetErasurePending7d` / `SupersetErasurePending25d` in `alert.rules.yml` (#1182, #1198, #1204). Rows no longer drop out at day 90 (#1213, #1218); the same isolation file covers "a missed 30-day target is recorded once and stays visible" (no record at 29 days, one at 31, not repeated).                                                               | _Pending_     | _Pending_  |
| 9   | Enablement consistency (`SUPERSET_DEPLOYMENT`) | ✅ Verified                             | `packages/redis/src/superset-selfcheck.ts`, `superset-selfcheck.test.ts`, `SupersetErasureConfigMismatch`, `SupersetErasureSelfcheckFailing` (#1152)                                                                                                                                                                                                                                                  | `PrabhuVijit` | 2026-11-02 |
| 10  | Production wiring complete                     | ✅ Verified                             | `packages/openbao-deploy/src/check-prod-compose.test.ts`, `scripts/setup-superset-oauth.ts`, `docs/runbooks/superset-erasure.md` (#1145)                                                                                                                                                                                                                                                              | `PrabhuVijit` | 2026-12-01 |

### C. Personal Data in the Audit Trail

| #   | Criterion                                   | Status      | Evidence                                                                                                                                                                              | Checked By    | Date       |
| --- | ------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------- |
| 11  | Typed SQL redacted before write             | ✅ Verified | `docker/superset/superset_config.py`, `test_audit_mapping.py`, `test_audit_realdb.py` (#1184)                                                                                         | `PrabhuVijit` | 2026-12-01 |
| 12  | Actor pseudonymised on erase                | ✅ Verified | `apps/api/src/services/user-erasure.ts`, `apps/api/tests/isolation/user-erasure-anonymization.isolation.test.ts`, `tenant-purge-role-savepoint.isolation.test.ts` (#1184, #1194)      | `PrabhuVijit` | 2026-12-01 |
| 13  | Tenant purge scrubs audit SQL               | ✅ Verified | `apps/worker/src/tenant-purge.ts`, `apps/worker/tests/isolation/audit-sql-scrub-batching.isolation.test.ts` (#1184, #1194)                                                            | `PrabhuVijit` | 2026-12-01 |
| 14  | Reporting audit retention cap (90d default) | ✅ Verified | `apps/worker/src/reporting-audit-retention.ts`, `packages/db/migrations/0167_reporting_audit_retention_index.sql`, `reporting-audit-retention-index.isolation.test.ts` (#1184, #1199) | `PrabhuVijit` | 2026-12-01 |
| 15  | Failed-job subject retention bounded (24h)  | ✅ Verified | `apps/worker/src/superset-erasure-options.ts`, `apps/worker/tests/isolation/superset-erasure-failed-cleanup.isolation.test.ts`, `docs/runbooks/superset-erasure.md` (#1183)           | `PrabhuVijit` | 2026-12-01 |
| 16  | User-removal paths enumerated               | ✅ Verified | `docs/runbooks/superset-erasure.md` ("User-removal paths") (#1183)                                                                                                                    | `PrabhuVijit` | 2026-12-01 |

### D. Exposure

| #   | Criterion                                                     | Status                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Checked By    | Date       |
| --- | ------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------- |
| 17  | Reverse-proxy blocks `/openwind/erasure/*` externally **(H)** | ⏳ Pending                | _Attach deployment proxy config snippet + recorded external refusal response_                                                                                                                                                                                                                                                                                                                                                                                                                  | _Pending_     | _Pending_  |
| 18  | Erasure endpoints rate-limited (10 req/min)                   | ⚠️ Verified (advisory CI) | `docker/superset/superset_config.py` (`_ERASURE_RATE_LIMIT_LUA`), `test_erasure_rate_limit_unit.py`, `test_erasure_endpoint.py`, `apps/worker/src/superset-erasure.ts`; real-Redis Lua tests green on PR #1196 pre-squash head `c6926c0e` ([job 142481248874](https://github.com/TinyPhi/OpenWind/actions/runs/46600784192/job/142481248874), squash-merged to `main`, advisory `continue-on-error: true`). Explicit fail-open on Redis error accepted in `docs/runbooks/superset-erasure.md`. | `PrabhuVijit` | 2026-12-01 |

### E. Decisions Only a Human Can Make (H)

| #   | Criterion                                                   | Status     | Evidence                                                                                                      | Checked By | Date      |
| --- | ----------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------- | ---------- | --------- |
| 19  | Legal basis & retention recorded (`D4`, `D6`, `D7`) **(H)** | ⏳ Pending | _Attach DPO/counsel record of legitimate interest basis, retention period, and fiduciary/processor split_     | _Pending_  | _Pending_ |
| 20  | Breach owner named & runbook reviewed (#639) **(H)**        | ⏳ Pending | `docs/runbooks/breach-notification.md` (currently has `TBD` in Open Facts table and is awaiting legal review) | _Pending_  | _Pending_ |

### F. Recorded Real Run, Then Enablement (H)

| #   | Criterion                                                      | Status     | Evidence                                                                                               | Checked By | Date      |
| --- | -------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------ | ---------- | --------- |
| 21  | Recorded Stage 2 end-to-end run in prod-configured env **(H)** | ⏳ Pending | _Attach run log: self-check ok, SSO login, SQL Lab query redacted, user erase + tenant purge verified_ | _Pending_  | _Pending_ |
| 22  | Staged enablement & post-enable verification **(H)**           | ⏳ Pending | _Record execution of ADR-019 Criterion 22 steps (1)–(7)_                                               | _Pending_  | _Pending_ |

---

## Human ADR-019 Edit Upon Sign-Off

Per `CLAUDE.md`, `docs/decisions/` files are human-authored. Once Criteria **7, 8 (#1212), 17, 19, 20, 21, and 22** are signed above, a human should update [ADR-019 Open Questions](../decisions/ADR-019-reporting-tenant-isolation.md#open-questions) to mark `OQ-3` resolved with:

> **OQ-3 (Resolved — #728):** User erase and tenant purge remove the user's data from Superset's metadata DB and flush its result cache automatically, retried until done, reconciled if not queued, rate-limited, and audited (`#728`). Superset's metadata DB is deliberately not backed up (spec D5).
