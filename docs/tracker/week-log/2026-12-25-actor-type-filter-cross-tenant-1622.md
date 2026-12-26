## 2026-12-25 — explicit cross-tenant test for the actorType=service audit filter (#1622)

**Session type:** Test
**PR:** the one that closes #1622
**Branch:** `fix/PLAT-1622-actor-type-filter-cross-tenant`

### Done

- Tenant B's admin asks for `actorType=service` and gets tenant B's row only, never tenant A's.
- The route is guarded twice, by the query's tenant filter and by RLS, so a test of the route alone fails only
  when both are gone. Two more tests check each guard by itself.
