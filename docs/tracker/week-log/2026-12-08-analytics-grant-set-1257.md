# 2026-12-08 — The reporting role's grants are pinned by a test (#1257)

ADR-001 Amendment 1 records that `analytics_user` reads seven relations, since migration 0113 withdrew every grant outside them, while thirteen older migrations still carry `-- analytics: included(...)` annotations for tables it cannot read. Nothing would have noticed a new grant.

## Done

- **`apps/api/tests/isolation/analytics-grant-set.isolation.test.ts`:** reads every privilege `analytics_user` holds on any relation or column from the catalog (`aclexplode` on `pg_class.relacl` and `pg_attribute.attacl`) and compares it with a checked-in list: table-level SELECT on `entity_types`, `reporting_instances`, `workflow_states` and `workflows`, and column-level SELECT on exact column lists of `entity_instances` (14), `tenant_users` (3) and `workflow_events` (12). A new grant, a wider privilege or an extra column fails it; so does a documented grant that disappears.
- The list sits in the test with the rule for changing it: edit the migration and the list in the same PR, and review the new surface against ADR-001 Amendment 1 (no payload column, no e-mail address, no search vector). A second guard checks the list itself never names `fields`, `search_vector`, `metadata` or `email`.
- **No `.github` change needed:** it is an api isolation test, so it runs in the existing isolation job. The ticket expected a CI change for this half.

## Tests

- 6 real-database tests. In a scratch database, a new table grant (`api_keys`), `UPDATE` on a granted column, a new column (`workflow_events.metadata`) and a withdrawn documented column each fail the test; the grants were restored and it passes again.

## Left for the owner (ADR-001, not decided here)

- The annotation convention. Thirteen applied migrations (0008 to 0102) carry `included(...)` annotations that do not describe live access. Editing applied migrations is poor history, so the options are to redefine the convention (the annotation records intent at creation, the grant list in this test is the source of truth) or to annotate forward. This test is the source of truth either way.
- `workflow_events.comment` is granted to `analytics_user` (free text). It is in the documented list because it is what the role holds today; whether it should be is a privacy call for the owner.
