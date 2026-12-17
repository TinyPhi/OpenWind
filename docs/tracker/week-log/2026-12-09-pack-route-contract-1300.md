# 2026-12-09 — #1300: demo-pack apply and the admin routes share their field schemas

The cross-tenant reference check, the cron floor and the template schema were already shared through `@platform/scheduler`; what the worker kept to itself was the bounds on a team, service, on-call label and a rule's name, description, cron, timezone and catch-up. It had drifted already: the pack schema did not trim names, the routes do.

- `@platform/teams` exports `TeamFieldsSchema`, `ServiceFieldsSchema`, `OnCallLabelSchema` (and the name and description primitives); `@platform/scheduler` exports `ScheduleRuleFieldsSchema`. The create routes extend them; the pack schema uses the same primitives; apply validates every value again with the route's schema before it writes (`checkedWithRouteSchema`). `@platform/teams` gains a `zod` dependency.
- Contract test in `apps/worker/src/demo-pack/route-contract.test.ts`, plus bounds tests in each package. Can it fail: putting the old untrimmed team name back in the pack schema fails two cases; restored, 31 pass.
- Not covered, by design: the routes' update schemas (partial, with defaults) and behaviours the routes add around the schema (overlap check on on-call windows, membership checks). The apply isolation test still covers what it did.
- Local note: my test shell set `SCHEDULE_MIN_INTERVAL_MINUTES=1`, which makes four cron-floor route tests fail; with it unset they pass.
