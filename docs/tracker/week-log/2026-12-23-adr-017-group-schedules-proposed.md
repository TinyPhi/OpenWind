## 2026-12-23 — ADR-017 addendum proposed: subject-group schedule rules

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-017-group-schedules`

At the owner's instruction, a Proposed addendum to ADR-017 was drafted from decisions D2, D13 and D18 of
the inspection module spec (PR #1442). Acceptance stays with the owner.

### Done

- Addendum 2026-12-23 (Decisions B1 to B3): a rule may name a target set and creates one record per
  member; a unique index on (rule, subject, period) with a required period key; catch-up for such
  rules covers the latest missed fire and records and alerts the older ones.
- The README lists it as waiting on the owner.

### Good to know

- The existing `week` template variable has no year, so the addendum adds `iso_week` for keys.
- A rule with a target refuses unknown template tokens at save; rules without one keep Decision 3's
  pass-through.
- Open questions B-1 (who receives the `MISSED` alert) and B-2 (write the `MISSED` rows inside the claim transaction) each have an owner and a trigger. The code writes missed rows after the claim, so a worker that dies between them loses them; B3 states that instead of promising more.
- The unique index covers `success` rows only, because the table's statuses are `success`, `failed` and `skipped`.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. Docs only, so no typecheck, lint or tests.
