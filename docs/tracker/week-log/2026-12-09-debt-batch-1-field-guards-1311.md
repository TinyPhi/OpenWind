# 2026-12-09 — Debt batch 1, part 2: the field cap and platform fields (#1311)

Two items of batch 1 of the engineering debt screen ([screen](../../reviews/engineering-debt-screen-2026-12-09.md)).

## #1292 G1, the lock

`assertFieldCapacity` took `SELECT ... FOR UPDATE` on the entity type row. For a platform type (tenant_id NULL, made by module seed SQL) that row is visible to a tenant but not updatable by it, so the lock took nothing. **Confirmed first with a failing test:** two simultaneous adds by one tenant on a platform type with 199 fields both got through. Now a transaction advisory lock keyed on the tenant and the type. The count a tenant is held to is the type's platform fields plus its own, so the lock is per tenant and type: other tenants' adds neither wait nor change the count.

## #1288 G1, global fields

The review feared a tenant deleting a field of a platform type could silently break other tenants' rules, because the reference scan sees one tenant's rules. Checked against the policy: a tenant cannot write a platform field at all (`tenant_field_write` allows only the tenant's own rows), so no other tenant's rules can be affected and the scan is complete for what a tenant can delete. The real defect was different: the delete matched nothing and still answered success, and the edit answered "not found". Both now refuse up front with `SYSTEM_FIELD_IMMUTABLE` and `platformField: true`, and the API message says it is a platform field. Real-database test that the field is still there afterwards and that the tenant's own field on the same type can still be edited and deleted.

## Checked

- 5 new real-database tests and 3 unit tests plus the existing ones: entity-engine and api typecheck and lint clean; field-limit, platform-field and field-delete-reference isolation tests and the error-mapping test all pass (33).
- Can it fail: with the lock line off, both simultaneous-add tests fail (including the old one on an ordinary type, which the row lock had kept passing); with the platform check off, the delete and edit tests fail. Files restored byte-identical.
