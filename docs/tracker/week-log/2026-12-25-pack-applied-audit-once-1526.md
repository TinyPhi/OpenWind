# 2026-12-25 — One platform pack.applied entry per applied version (#1526)

**Track:** none (solution packs, ADR-022 Amendment 2; a race found in the review of #1519).

## Done

- `recordPackAppliedOnce` in `apps/worker/src/demo-pack/apply.ts` writes the platform `pack.applied` entry. In one
  transaction it takes `pg_advisory_xact_lock` on (tenant, pack, version), checks for an entry and inserts only if
  there is none. The applying run's post-commit write and `ensurePlatformAuditRecorded`'s backfill both use it, so
  two concurrent applies of one version leave exactly one entry.
- No migration. `recordPlatformAdminAction` and its other callers are unchanged. The applying run still logs and
  rethrows when its write fails.
- Tests: the lifecycle isolation test now asserts exactly one platform entry after two concurrent applies, and the
  `it.todo` is a real test that runs the two writers at the same moment six times and finds one entry. The unit
  test's database mock gained `db.transaction`.

## Found while building

- When the backfill wins the race, the one entry carries `backfilled: true` and the stored owner rather than the
  applying run's plain metadata. That is accurate about who wrote it; the issue only asked for one entry.
- On Windows, `loader.test.ts` (symlinks), `superset-compose-logging.test.ts` and
  `superset-erasure-removal-paths.test.ts` fail on `main` too. Not touched here.

## Not done

- The isolation tests were not run against a local Postgres in this session; CI's isolation job is the check.
