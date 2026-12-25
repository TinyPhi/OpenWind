## 2026-12-25 — Integration contract: correct two stale lines after the #1505 audit

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1505-integration-contract-housekeeping`

An audit of #1505 against `main` found three lines that no longer match what happened on 2026-12-24.

### Done

- **`docs/specs/README.md`, integration-contract row:** it said the reviewer's decisions were pending. They were
  recorded on PR #1484 on 2026-12-24; what is pending is the reviewer's re-review of the second-review fixes.
- **`docs/specs/README.md`, adr-012-amendment-2-draft row:** same correction to when the draft can be placed.
- **`docs/specs/adr-012-amendment-2-draft.md`, placement step 3:** it said ADR-012's **Amended by** cell in
  `docs/decisions/README.md` reads `—`. It reads `Amendment 1` today.

### Issues

- #1505: the service-key `transition` gate item is ticked (built in #1524).
- #1508: a comment proposes closing it; every item is done or tracked in #1473 or #1505.
