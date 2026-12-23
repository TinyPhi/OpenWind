## 2026-12-23 — ADR-026 Amendment 2 proposed: locked column and every-row condition

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-026-locked-column`

At the owner's instruction, a Proposed Amendment 2 to ADR-026 was drafted from decision D6 of the
inspection module spec (PR #1442). Acceptance stays with the owner.

### Done

- Amendment 2: a column may be `locked` (only an admin changes a locked cell after the row exists);
  two transition conditions, `every_row` and `some_row` (no pass on an empty table); the operators go
  to transitions only, not to automation rules.
- The README lists it as waiting on the owner.

### Good to know

- The entity-engine write path does not receive the actor's roles today, so passing them in is part of the work.
- A condition on a computed column is refused at save, because computed values are not stored.
- Open questions Q-A1 to Q-A3 have an owner and a trigger. Q-A2 is a gap found while drafting: a worker could
  delete a row whose cells are locked.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. The ADR sections it amends and the ADR-002
  ownership of conditions were checked. Docs only, so no typecheck, lint or tests.
