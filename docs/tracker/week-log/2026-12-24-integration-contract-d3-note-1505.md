## 2026-12-24 — Integration contract: what happens to work items a replaced service created before T3

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1505-d3-note`

One item from #1505, the issue that tracks what is left of the integration contract after PR #1484 merged.

### Done

- **`docs/specs/integration-contract.md` D3:** one sentence added under the precedence rule. Work items a
  service created before T3 carry no `source_system`, so a slug transfer never moves them. When that service
  is replaced, a tenant admin reassigns or closes its open pre-T3 items by hand.

### Not done (needs a human)

The rest of #1505 stays open: placing and accepting ADR-012 Amendment 2, closing T1, deciding the contract's
status, accepting the five split-out specs, and the prerequisites (#1237, T21, the #1473 `transition` gate).
ADRs and acceptance are human work.
