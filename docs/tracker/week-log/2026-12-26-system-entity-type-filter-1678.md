## 2026-12-26 — system entity types and tenant writes (#1678)

### Done

- `updateEntityType` and `deleteEntityType` filter on the caller's tenant only, in the check and the statement. Isolation test runs without row-level security.
