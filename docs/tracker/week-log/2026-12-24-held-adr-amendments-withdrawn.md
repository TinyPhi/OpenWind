## 2026-12-24 — ADR-017 addendum and ADR-026 Amendment 2 withdrawn

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/withdraw-held-adr-amendments`

On 2026-12-24 the owner decided where OpenWind stops: it runs the process (who does what next, approvals,
overdue, escalation, the decision audit) and holds the work item, while a domain product holds the thing and its
evidence ([decision comment on #1465](https://github.com/TinyPhi/OpenWind/pull/1465#issuecomment-8007818650)).
Two Proposed amendments were drafted for the inspection spec and do not fit that line.

### Done

- Removed the ADR-017 addendum of 2026-12-23 (Decisions B1 to B3: group schedule rules, a per-cycle guard,
  catch-up) from `ADR-017-temporal-scheduler.md`. The accepted addendum of 2026-11-30 is untouched.
- Removed ADR-026 Amendment 2 (a locked column and conditions over every row) from `ADR-026-line-items-field.md`.
  Amendment 1 is untouched.
- Removed their two rows from the README's waiting table and added one dated row to the decisions log. Both
  ADRs' `Amended by` lines no longer name the removed text.

### Good to know

- Nothing was built from either amendment, so no code changes. The git history keeps the removed text and the
  owner's answers to its open questions stay in the comments on #1457, #1459 and #1465.
- They come back as new amendments only if a customer with no source system, or a second pack, needs
  them.
- `docs/specs/inspection-module.md` and `docs/specs/inspection-module-engine-proposals.md` still name an ADR-017
  and an ADR-026 amendment as tasks (T9, T17, T20, P2, P3). The spec is reshaped to a small review pack in its own
  follow-up PR, which will drop those tasks.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. Docs only, so no typecheck, lint or tests.
