## 2026-12-25 — Integration contract: correct two stale lines after the #1505 audit

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1505-integration-contract-housekeeping`

An audit of #1505 against `main` found three lines that no longer match what happened on 2026-12-24.

### Done

- **`docs/specs/README.md`, integration-contract row:** it said the reviewer's decisions were pending. On
  2026-12-24 the reviewer (abmish) recorded them, approved the second-review fixes (`5fa19bf5`), and PR #1484 merged.
- **`docs/specs/README.md`, adr-012-amendment-2-draft row:** the draft no longer waits on a review; it waits only
  on a human placing it in ADR-012 (ADRs are written by humans).
- **`docs/specs/adr-012-amendment-2-draft.md`, placement step 3:** it said ADR-012's **Amended by** cell in
  `docs/decisions/README.md` reads `—`. The step now says to change the cell from its current value, so it
  cannot go stale again.

### Issues

- #1505: the service-key `transition` gate item is ticked (built in #1524).
- #1508: a comment proposes closing it; every item is done or tracked in #1473 or #1505.

### Not done

- The contract's header still reads `status: review`, and so does its index row. Moving it is the spec owner's call.
