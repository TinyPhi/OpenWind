## 2026-12-27 — turbo no longer replays a test result that a change could alter

**Session type:** bug fix
**PR:** to be raised
**Branch:** fix/PLAT-TBD-turbo-test-cache
**Issue:** to be filed

`test:isolation` listed only `tests/isolation/**` and the Redis helper as inputs. A change in the app's own `src`, or
in a migration, left its hash the same, so turbo could answer with an old pass from the cache. `test` left out files
outside the package that unit tests read.

- `test:isolation` is no longer cached, like `test:e2e`: both run against a real database, which no file hash describes.
- `test` now also counts the migrations (read by `db` and `api`), the module seeds (`api`, `worker`), the observability
  config (`telemetry`), the compose files (`worker`, `openbao-deploy`) and `Dockerfile.bootstrap` (`openbao-deploy`).
- `scripts/lib/turbo-test-cache.test.ts` checks both.

The cost: a change to one of those files makes every package's unit tests run again.

Not covered: a few architecture tests in `api` and `worker` read the source of other apps. The ones in `api` run
uncached in the lint job; the scan in `worker` (`superset-erasure-removal-paths.test.ts`) does not.
