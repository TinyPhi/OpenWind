# 2026-12-10 — one definition of the dashboard numbers, part 1 (#1341 Q4)

Owner decision A′ on #1341: the Overview endpoint's queries are the single definition; Analytics consumes it; Reporting stays separate, kept honest by a definitions doc and a consistency test.

- **Found first:** Analytics and Overview did not just count differently, they meant different things by "overdue". Analytics' "needs attention" is time in the current state beyond the state's SLA hours (using `updatedAt`, only a proxy for when the record entered the state); Overview's overdue is the due date. Both are useful, so they are now two named metrics: **overdue** (due date) and **past SLA** (time in state).
- **Built:** `kpis.pastSla`, `byWorkflow` (all workflows of the tenant, with `isActive`, so Analytics' per-workflow table can be filled from it) and `needsAttention` on the endpoint; hours in state come from the latest `workflow_events` row into the current state, else creation. Real-database tests, fixed clock: three past-SLA records, one of them re-opened two days ago (36 h past, where counting from creation would say 458), ordered by hours past; per-workflow rows add up to the headline figures; tenant B sees only its own; another tenant's workflow id returns nothing.
- **Defined:** `docs/specs/metric-definitions.md`.
- **Not yet:** T2 (Analytics reads the endpoint and stops counting; the page is 1,638 lines, and its recent records, daily sparklines and state donut also use the loaded records, so this is its own PR) and T3 (the consistency test against the analytics views; Superset is off for current prospects).
- **Cost to measure (#1341 G1):** three more queries per view, and one latest-transition lookup per open record in an SLA state.
