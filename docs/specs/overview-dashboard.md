# Staff overview dashboard

> One page of tiles and charts for the people who run the work (admin and agent), computed on the server,
> inside the app. Chosen for the current prospects in place of embedded Superset, which stays optional.

status: in-progress
created: 2026-12-10

---

## §G Goal

An admin or agent opens **Overview** and sees, without any setup: how much work is open and overdue, how much
came in and got resolved against the previous period, how long resolving takes, where the work sits, and who
holds it. It works the same for every module (helpdesk, housekeeping, consignment) because it reads workflow
states, not a module's own fields.

## §C Constraints

| constraint   | value                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------- |
| audience     | admin and agent. A customer gets 403 from the API                                        |
| tenancy      | every query filters `tenant_id` and runs under `withTenantContext`; no cross-tenant read |
| data volume  | the page downloads no records; counts are computed in SQL                                |
| bundle       | the chart library (Recharts) loads with the Overview route only                          |
| out of scope | Superset, per-module custom charts, saved dashboards, export, drill-down links           |

## §I Interface

`GET /dashboard/overview?days=7|14|30|90&workflowId=<uuid>` returns `{ data }`:

| field                             | meaning                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `kpis.open`, `kpis.overdue`       | records not in a terminal state; of those, due date passed                                              |
| `kpis.created`, `kpis.resolved`   | `{ current, previous }`: this period and the one before                                                 |
| `kpis.avgResolutionHours`         | average hours from creation to a transition into a terminal state, this period; null if none            |
| `series`                          | one row per UTC day: `created`, `resolved` (zero-filled)                                                |
| `byState`                         | records per state in workflow order, with the state's colour and terminal flag                          |
| `bySeverity`, `aging`, `workload` | open records by severity (`unset` included), by age bucket, and the top 8 assignees (null = unassigned) |
| `workflows`                       | the tenant's active workflows, for the filter                                                           |

**Who sees `workload`** (owner decision on #1341, 2026-12-21): an admin gets the top 8 assignees. Any other viewer gets only their own row and the unassigned row, chosen in the query before the limit. Every other field is the same for both.

**What `workflows` and `byState` list** (#1341 S1, S2). `workflows` is the active workflows by name, at most 200 (`OVERVIEW_MAX_WORKFLOWS`, the same cap as the per-workflow table `byWorkflow`); past that the later names are left out of both. `byState` with one workflow selected has one bar per state of that workflow, in its order, so two states that share a label stay two bars. With none selected it groups by label and colour across workflows: the same state name in the same colour is one bar, and the same name in two colours is two bars. A tenant with no workflows gets zero counts, empty lists, the five age buckets at zero and a zero-filled series.

Definitions: **open** is a current state that is not terminal; a **resolution** is a transition into a terminal
state (a reopened and re-resolved record counts twice); records with no workflow, and deleted records, are left out;
days are UTC.

## §R Requirements

R1: The numbers are right and tenant-scoped.
✓ a real-database test with two tenants (one sharing a user id) checks every figure against known data, including the previous period, zero-filled days and the exclusions.
✓ a customer gets 403; an unsupported `days` or a malformed `workflowId` is refused.

R2: The page is useful at a glance and on a phone.
✓ five tiles (open, overdue, created, resolved, average time to resolve) with the change against the previous period; five charts (created and resolved per day, records by state, open by severity, open by age, open work by person).
✓ tiles and charts reflow to one column at 390px; each chart has a text description for a screen reader.
✓ period and workflow filters; empty, loading, failure-with-retry and not-for-you states.

R3: Every string is translated.
✓ the 11 locales have every key (the completeness test enforces it).

## §T Tasks

| id  | task                                                                                                   | status                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| T1  | endpoint, SQL, isolation test                                                                          | done                                                                                                  |
| T2  | page, charts, nav, route, locales, tests                                                               | done                                                                                                  |
| T3  | phone check on a real device; tune chart heights                                                       | todo                                                                                                  |
| T4  | decide the fate of the older Analytics page (it counts in the browser) and the embedded Reporting page | decided 2026-12-10 (#1341): one definition, enforced; see [metric-definitions](metric-definitions.md) |

## §B Notes and limits

- The older **Analytics** page aggregates in the browser; this page replaces its job with server counts. Both exist for now.
- Days are UTC. A tenant far from UTC sees a day boundary a few hours off.
- Cost and cache (#1341 G1, measured 2026-12-21): the figures are one SQL statement that builds the tenant's records in scope and the set past SLA once. On a seeded tenant of 200,000 records and 740,000 workflow events, on a laptop, as the application's role under row-level security, a request took about 10.9 s with the earlier eight statements and takes about 5 s now, with identical output. The answer is kept in the cache Redis (`getCacheRedis`) for 60 s per tenant, period, workflow and audience (all admins share one entry; any other viewer has their own, because workload by person is for admins only), so a repeat view takes about 2 ms and callers that miss together share one computation. The figures can be up to a minute old: an answer kept at 23:59:30 is served until 00:00:30 with yesterday as the last day of the series, which is fine for a dashboard. The assignee names in them live as long, and an erasure cannot remove them from the cache sooner (see `docs/specs/gdpr-erasure-coverage.md`, "Caches"). `bySeverity` is listed by name; before #1417 its order was not defined, so nothing should rely on the old one. A Redis that is down or slow means the page is computed, not refused. The key carries an `audience`, set by the route from the viewer: a change that lets two callers of one tenant see different figures must put that difference there. Under about 1 s on a miss would need counts kept up to date as records change, which is a design change (a decision, not a tuning), tracked in #1427.
- Bundle (#1341 S4, measured 2026-12-22 from a production build of `apps/admin-ui`): Recharts is imported by `pages/overview.tsx` only and ends up in one chunk, `overview-*.js`, about 488 kB (137 kB gzipped). The main `index-*.js` chunk is about 591 kB (186 kB gzipped) and holds no chart code, so people who never open the Overview do not download it.
