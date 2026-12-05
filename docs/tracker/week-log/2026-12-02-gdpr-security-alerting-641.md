# 2026-12-02 — Security-relevant alerting beyond the third-party API (#641, #639)

**Session type:** Security / Observability + Docs
**Branch:** `feat/PLAT-639-641-gdpr-breach-runbook-alerts`
**Issues:** #641, #639

- **Done (#641):**
  - Added bounded-cardinality OTel/Prometheus counters in `packages/telemetry/src/metrics.ts`: `openwind_auth_failures_total`, `openwind_rls_denials_total`, `openwind_export_volume_total`, and `openwind_export_rows_total`.
  - Instrumented `apps/api/src/middleware/telemetry.ts` (`401`/`403` across `api`, `platform_admin`, `third_party`), `apps/api/src/middleware/error-handler.ts` (Postgres `42501`), `apps/api/src/routes/exports/download.ts` and `apps/api/src/routes/platform/user-export.ts` (cross-tenant denials + export volume), `apps/api/src/routes/entity-types/export.ts` (sync/async export volume + rows), and `apps/worker/src/export-worker.ts` (async export completion volume + rows).
  - Added `recordExportVolumeAndMaybeAlert` in `apps/api/src/lib/misuse-alerts.ts` (tenant-isolated Redis counters with `withRedisTimeout` fail-open and `withTenantContext` for `fireMisuseAlert`).
  - Added `SecurityAuthFailuresHigh`, `SecurityRlsDenialBurst`, and `SecurityExportVolumeAbnormal` in `docker/observability/alert.rules.yml` (routed via Alertmanager) and `promtool` test cases in `docker/observability/alert.rules.test.yml`.
- **Done (#639 sync):**
  - Updated `docs/runbooks/breach-notification.md` ("What this platform can and cannot detect today") to reflect `#641` alerts and `#640` closure, while keeping the honest limitation that silent 0-row RLS `SELECT` filtering is not logged.
- **Human-only (#639 remaining):**
  - `TBD` intake/on-call/legal contacts in `docs/runbooks/breach-notification.md`, legal review sign-off, and adding the cross-reference link in `docs/decisions/ADR-015-observability-compliance.md`.
