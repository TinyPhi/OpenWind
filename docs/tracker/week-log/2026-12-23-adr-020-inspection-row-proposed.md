## 2026-12-23 — ADR-020 Amendment 1 proposed: `inspection` joins the catalogue

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-020-inspection-row`

At the owner's instruction, a Proposed Amendment 1 to ADR-020 was drafted from decisions D9 and D12 of
the inspection module spec (PR #1442). Acceptance stays with the owner.

### Done

- Amendment 1: one catalogue row, `inspection`, `optional`, coordination-native (proposed); the four
  criteria applied to it one by one; what the classification commits the platform to, and what stays in
  private packs.
- The README's waiting row now points at the amendment instead of waiting for the spec.

### Good to know

- Criteria 1 and 2 hold with a caveat each. Q-A1 asks whether the field capture counts toward "moving a
  record between roles"; Q-A2 asks whether a bulk-loaded subject list stays thin. Each has an owner and a trigger.
- If the owner reads criterion 1 as the whole offering, the module is domain-deep and Decision 4 applies.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass (the reference check caught a path not yet on
  main, which was reworded). Docs only, so no typecheck, lint or tests.
