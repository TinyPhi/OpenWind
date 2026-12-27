# 2026-12-27 — erasure and the assignee in schedule rule templates (#1713)

A user id in `schedule_rules.template` (the assignee, or a value under `fields`) sits inside jsonb, where the column
coverage guard cannot see it. Erasure now replaces it with `[REDACTED]`; a template needs an assignee or a team, so the
value cannot be removed. It takes the same per-pack lock as pack apply and owner reassignment. The pack listing
already reports such a rule as stale, and pack owner reassignment moves it. A pack rule nobody had edited gets its
stored content hash updated, so the next upgrade does not read the redaction as the tenant's edit. The hash helpers
moved from the worker to `packages/scheduler` so the API can use them. A dedicated isolation test covers the case.
