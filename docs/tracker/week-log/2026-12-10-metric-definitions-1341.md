# 2026-12-10 — one definition of the dashboard numbers, part 1 (#1341 Q4)

Owner decision A′ on #1341: the Overview endpoint's queries are the single definition; Analytics consumes it; Reporting stays separate, kept honest by a definitions doc and a consistency test.

- **Found first:** Analytics and Overview did not just count differently, they meant different things by "overdue". Analytics' "needs attention" is time in the current state beyond the state's SLA hours (using `updatedAt`, only a proxy for when the record entered the state); Overview's overdue is the due date. Both are useful, so they are now two named metrics: **overdue** (due date) and **past SLA** (time in state).
- **Built:** `kpis.pastSla`, `byWorkflow` (all workflows of the tenant, with `isActive`, so Analytics' per-workflow table can be filled from it) and `needsAttention` on the endpoint; hours in state come from the latest `workflow_events` row into the current state, else creation. Real-database tests, fixed clock: three past-SLA records, one of them re-opened two days ago (36 h past, where counting from creation would say 458), ordered by hours past; per-workflow rows add up to the headline figures; tenant B sees only its own; another tenant's workflow id returns nothing.
- **Defined:** `docs/specs/metric-definitions.md`.
- **Not yet:** T2 (Analytics reads the endpoint and stops counting; the page is 1,638 lines, and its recent records, daily sparklines and state donut also use the loaded records, so this is its own PR) and T3 (the consistency test against the analytics views; Superset is off for current prospects).
- **Cost to measure (#1341 G1):** three more queries per view, and one latest-transition lookup per open record in an SLA state.

## Review round (PrabhuVijit, #1352)

- **M1, a real bug of mine:** the past-SLA clock restarted on any event whose to-state equalled the current state. Comments, tags, severity changes, attachments, file downloads and field edits are all stored that way, so a ticket breached for five days dropped out of every figure the moment someone commented on it, and the tickets being worked hardest were the ones most likely to vanish. The fix is the filter `resolutionsCte` already uses, `from_state IS DISTINCT FROM to_state`. My first test data had one event, a real transition, so it could not show this. Now a comment on one breached record and a severity change on another are in the seed; without the filter four tests fail.
- **G1:** the total came from its own query, computing the breached set a third time; it is now a column of the per-workflow statement, so it is also the full count when there are more than 200 workflows.
- **S1, S2:** the 200-row limit is in the spec and the comment on `byWorkflow` says what the rows are (every workflow, zeros included).
- **S3:** the "state with no SLA" test passed only because a resolved record is closed. A third tenant now has open records in a state with no SLA, one with `sla_hours = 0` and one with a real SLA: only the last counts.
- **What I should have done at the start:** counted what else writes to `workflow_events` before treating "an event into the current state" as "the record entered the state".
