# 2026-11-30 — Superset erasure monitoring follow-ups (#1195)

The non-blocking findings from PrabhuVijit's re-review of #1182 that were taken out of that PR.

## Done

- **G-N1** No subject label is exported any more. The age gauge is per tenant
  (`openwind_superset_erasure_oldest_open_age_seconds{tenant_id}`), the two alerts and the promtool
  cases follow, and runbook step 1 now carries the audit-log query that lists a tenant's open erasures.
  The Redis snapshot cap always keeps each tenant's oldest entry, because the gauge reads only that one.
- **G-N2** The same-resource `completed` and `failed` siblings are time-ordered, so a subject erased,
  re-added and erased again is not hidden by the first episode. Isolation tests: complete then
  re-delete, terminal failure then re-delete, both episodes completed. The first two fail without the fix.
- **G-N3** The reconcile sweep lists tenants in `deleted` status too (`listSweepTenants({ includeDeleted })`);
  the default list used by the other sweeps is unchanged.

## Not done

- **G-N4** (a `superset_erasure.breached` audit row at day 30) adds a new audit action and may need an
  ADR-019 amendment; it waits for a decision. **G-N5** (per-tenant count floor) and **S-N1 to S-N3** stay in #1195.

## Found while fixing

- Per-tenant series still stay in the exporter at `0` after a tenant's last erasure completes, until the
  process restarts. That set is bounded by the number of tenants and carries no personal data.
- The fixed container names in `docker-compose.yml` (`ow-database`, `ow-cache`) mean a second checkout's
  `docker compose up` reuses the main project's data volume, so it is not a fresh database. The isolation
  tests here ran on a throwaway database migrated from scratch.

## Verification

- `pnpm test:alerts` (promtool, 19 rules) passes; worker, redis and telemetry unit tests pass; the reconcile
  isolation suite passes (16) on a freshly migrated database.
