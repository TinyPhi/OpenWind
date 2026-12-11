# 2026-12-11 — Analytics reads the Overview endpoint (#1341 step 2)

Owner decision A′ on #1341: one definition, enforced. Step 1 (#1352) put the numbers on the endpoint; this moves the second page onto it.

- **What was wrong with the page:** it fetched each workflow's records with `/entities` (one page, so a tenant with more records than a page got wrong totals) and counted open, closed, the donut, the sparkline and the needs-attention list in the browser. Its "overdue" was past SLA (time in state from `updatedAt`) and the headline count was the length of a five-row list, so it could never say more than 5.
- **Now:** the page reads `/workflows` and `/modules` for the cards and `GET /dashboard/overview?days=7` for every number. The endpoint gained `recent` (the 8 newest records with title, state, UTC time and the assignee's name), so no records or users fetch is left. Past SLA is the endpoint's full count and is labelled "past SLA".
- **Tests:** the endpoint's `recent` on a real database (order, titles, assignee names, tenant B sees its own name for the shared user id). The page: the same KPI figures as before for the fixture, no `/entities` or `/users` request, the assignee name from the server, and "9 past SLA" shown while only one row is listed, with the word "overdue" nowhere on the page.
- **Difference worth knowing:** a recent record shows its state's label ("In progress"), where the old page showed the raw state name ("in_progress"); the donut groups states by label and colour across workflows, as the Overview does (#1341 S2).
- **Not done:** T3 of the definitions doc, a test that runs one dataset through the endpoint and the analytics-view SQL; Superset is off for current prospects.
- **Process:** built on top of #1352's branch locally and not pushed, because a PR stacked on an unmerged one is stranded by a squash merge; it is re-applied on main once #1352 merges.
