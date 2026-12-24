# GH #1508 — Record disable-only decision for `registered_services`

- **Date:** 2026-12-24
- **Branch:** `docs/PLAT-1508-disable-only-decision`
- **Scope:** Docs only — record the disable-only decision for `registered_services` in `docs/specs/integration-contract.md` (D3 & T3) and the legacy pre-T3 item note (#1505).

## Changes

- Updated `docs/specs/integration-contract.md`:
  - **D3:** Recorded that registered services are **disabled, never hard-deleted** (no `DELETE` route; the `api_keys` foreign key also blocks removing a referenced service), keeping the retired service's `source_slug` reserved until transferred or released.
  - **D3:** Added the `#1505` note that pre-T3 items with no `source_system` stay with their creating service; when that service is replaced, a tenant admin reassigns or closes its open pre-T3 items by hand, since the successor never reaches them through the slug. The wording comes from #1521, closed in favour of this PR.
  - **T3:** Explicitly noted disable-only (no `DELETE` route) for `registered_services`.
