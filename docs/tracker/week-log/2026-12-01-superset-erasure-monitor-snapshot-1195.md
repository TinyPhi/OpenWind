# 2026-12-01 — Superset erasure monitor: counts, staleness, logging (#1195 G-N5, S-N1, S-N2)

The last three items of #1195, in one PR with no migration: they all concern the Redis snapshot and
the gauges that read it. (G-N4 and S-N3 are in their own PR with the migrations.)

## Done

- **G-N5** The snapshot stores a count per tenant. A failed tenant carries its own previous count, so
  completions in healthy tenants lower the total while it keeps failing; the old
  `max(current + carried, previous total)` floor could never go down. A snapshot from before the key
  existed falls back to the carried entries' length for one round.
- **S-N1** `openwind_superset_erasure_last_sweep_timestamp_seconds` and `SupersetErasureMonitorStalled`
  (warning, 30 minutes, `for: 5m`). A dead monitor froze the age gauges, so the 7-day alert could never
  fire for an erasure still under 7 days. The time is kept 30 days (the snapshot only 15 minutes), so a
  stopped monitor still reads as stale. An explicit `SUPERSET_DEPLOYMENT=off` clears it; a stale
  self-check or a cache-only worker does not, so that fault shows.
- **S-N2** The four Superset gauge callbacks log at debug instead of `catch {}`.

## Found while fixing

- The exporter holds a series at its last value once its callback stops observing it, which is exactly
  what makes the timestamp gauge work for staleness: `time() - x` keeps growing.
- Held age series and the staleness alert disagree after an intentional `off`: the age series stay
  until the API and worker restart (documented), while the staleness alert is cleared at once.

## Not done

- `absent()` on the timestamp: a deployment that has never published has no series by design, so an
  absent-alert would fire for every deployment without Superset.

## Verification

- Redis (64), telemetry (51), worker unit and DB suites, promtool (stall, recovery and never-published
  cases), typecheck and lint across the monorepo.
