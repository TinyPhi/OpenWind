# 2026-12-25 — transition-outcomes spec ready for owner sign-off (#1592)

**Track:** none (integration contract follow-up, #1505 B1). **Decision:** none yet; the owner signs off (T1).

## Done

- Ran `/spec-review` on `docs/specs/transition-outcomes.md` and fixed its blockers in the spec text. Status moved
  from `draft` to `review`.
- Added the contract's R17 follow-up that T20 left out (R6, T4): a tenant list of service-permitted transitions, and
  the flag cleared, with an audit entry, when a deciding outcome is saved on one.
- Classed bulk state changes and admin overrides, which name no transition, so a bulk move cannot skip the
  contract's R6 version check (R5, pending Q-2).
- A recorded transition keeps the outcome it ran with; outcome edits are audited (R2, R3, V3). `deciding` is read
  from one place (R4, V2). Added §I and Questions.

## Not done

- Owner answers to Q-1 to Q-6. Q-1 (does a terminal transition without an outcome count as deciding for R6 and
  R7) may need a line in the contract's R6 and in ADR-012 Amendment 2 C2, which humans own.
- `integration-contract.md` and `docs/decisions/` are unchanged.
