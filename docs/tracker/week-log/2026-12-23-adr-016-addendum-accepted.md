## 2026-12-23 — ADR-016 addendum status set to Accepted

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-016-addendum-accepted`

The owner accepted the ADR-016 Addendum of 2026-10-28 (team membership, recurring on-call rosters,
Decisions A1 to A4) as written. The decision is recorded in the owner-decision comment on PR #1447.
The tables and the rotation worker it describes were already built and merged, so only the status
line was out of date.

### Done

- The Addendum's status line in ADR-016 now reads "Accepted (owner, 2026-12-23)", and the sentence
  that promised this change is removed.
- The README's waiting row for this status is removed.

### Good to know

- This changes a status line and nothing else. No decision text changed, and no code.
- The ADR-016 Decision 6 banner (SMS through NMS) is not part of this change. It waits for the owner's
  ADR-025 amendment.

### Verification

- `prettier --check` on both files and `pnpm check-adr-references`: run before the commit. Docs only, so no typecheck, lint or tests.
