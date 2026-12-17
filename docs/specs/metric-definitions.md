# Metric definitions

> One definition of each number the product shows about work, and the surfaces that must agree. Owner decision on #1341 (2026-12-10): one source of truth shown in several places.

status: in-progress
created: 2026-12-10
updated: 2026-12-10

---

## §G Goal

- Every surface that shows "open", "overdue", "past SLA" and the like gets the number from the same server-side definition, so two pages never disagree because they counted differently.
- Where a number must be computed by a tool that cannot call the API (Superset reads the analytics database), the definition here is what its query has to match, and a test checks it.

## §D Definitions

All counts are per tenant, over **records in scope**: records with a workflow, not deleted. Days are UTC days. A record's _state_ is its current state in its workflow.

| Metric                 | Definition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Open**               | In scope, and the current state is not a terminal state of the workflow.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Closed**             | In scope, and the current state is a terminal state.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Overdue**            | Open, with a due date, and the due date is earlier than now. A record with no due date is never overdue.                                                                                                                                                                                                                                                                                                                                                                                    |
| **Past SLA**           | Open, in a state whose `sla_hours` is set and greater than zero, and the hours spent in that state exceed `sla_hours`. Hours in state run from the latest transition into the current state, or from creation if there has been none. A transition is an event whose from-state differs from its to-state: a comment, tag, severity change, attachment, file download or field edit is stored with both equal to the current state and does not restart the clock. Not the same as overdue. |
| **Created** (period)   | In scope, `created_at` within the period. The previous period is the same length immediately before it.                                                                                                                                                                                                                                                                                                                                                                                     |
| **Resolved** (period)  | A transition into a terminal state, with `from_state` different from `to_state`, of a record in scope, within the period. One row per transition: a record resolved twice counts twice.                                                                                                                                                                                                                                                                                                     |
| **Average resolution** | For resolutions in the period: the mean of (transition time minus the record's creation), in hours.                                                                                                                                                                                                                                                                                                                                                                                         |
| **By state**           | Records in scope grouped by the state's label and colour, in the workflow's sort order.                                                                                                                                                                                                                                                                                                                                                                                                     |
| **By severity**        | Open records grouped by `severity`; none set reads as `unset`.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Age**                | Open records bucketed by time since creation: under 1 day, 1 to 3, 3 to 7, 7 to 14, over 14.                                                                                                                                                                                                                                                                                                                                                                                                |
| **Workload**           | Open records grouped by assignee (none is its own row), the top 8.                                                                                                                                                                                                                                                                                                                                                                                                                          |

## §S Surfaces

| Surface                                   | Source                                                                     | Status                                                                                                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Overview page (`GET /dashboard/overview`) | The definition itself, in SQL: `apps/api/src/routes/dashboard/overview.ts` | Done. Also returns `kpis.pastSla`, `byWorkflow` and `needsAttention` (#1341).                                                                          |
| Analytics page                            | `GET /dashboard/overview?days=7`; it counts nothing itself                 | Done (#1341 step 2). Its "needs attention" figure is **past SLA**, labelled as such; it shows no overdue (due date) figure.                            |
| Reporting (embedded Superset)             | Superset datasets over the analytics views                                 | Off for current prospects. When on, its "open", "overdue" and "past SLA" datasets must match this page; the consistency test below is not written yet. |

## §T Tasks

| id  | task                                                                                                         | status |
| --- | ------------------------------------------------------------------------------------------------------------ | ------ |
| T1  | Overview endpoint returns past SLA, per-workflow counts and the needs-attention list, with a test            | done   |
| T2  | Analytics takes its KPIs, workflow table and needs-attention list from the endpoint; drop browser counting   | done   |
| T3  | Consistency test: one seeded dataset through the endpoint and the analytics-view SQL; fail on any difference | todo   |

## §B Notes and limits

- **Titles in the needs-attention list** come from the record's `subject`, `title` or `name` field, read directly in SQL. The records API redacts fields by sensitivity for some callers; this list does not. The Overview is open to admins and agents, who can already read these records tenant-wide, but a tenant that marks its title field `pii` would still see it here.
- **Cost:** two more queries per page view (the per-workflow rows with the past-SLA total, and the needs-attention list), each running one lookup of the latest transition per open record in an SLA state. Measure on a large tenant before this is anyone's landing page (#1341 G1).
- **200 workflows:** `byWorkflow` stops at 200 rows, by name. Past that its rows no longer add up to the headline figures; `kpis.pastSla` always counts every record, not just those of the listed workflows.
