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

## Review round 1 (PR #1615, 2026-12-25)

- M-1: a save that sets a deciding outcome and `servicePermitted: true` together returns 422; a cleared flag is
  listed with when and by whom, and notifies the expiry notice's recipients (proposed, Q-8).
- M-2: no terminal transition is service-permitted whatever its outcome (§C, V5); owner to confirm and align the
  contract's V6 and ADR-012 Amendment 2 C2 (Q-7). Q-1's opt-out is flagged as a residual needing sign-off.
- G-1 tie-break, G-2 migration number and lock, S-1 bulk and override test, S-2 optional editor hint.

## Owner sign-off (2026-12-25)

- The owner (PrabhuVijit) answered Q-1 to Q-6 on 2026-12-25 (relayed from the #1473 session) and Q-7, Q-8 on
  2026-12-25, each time choosing the proposed answer. The spec records each answer, T1 is done and the status
  is `approved`.
- Q-1 widens "deciding" to an unlabelled transition into a terminal state, so R4 and V2 now read the target
  state too.
- Drafted ADR-002 Amendment 4 (`docs/specs/adr-002-amendment-4-draft.md`) with steps for a human to place it,
  and a row for it in `docs/specs/README.md`.

## Review round 2 (abmish, 2026-12-25)

- Corrected the notice recipients in R6, Q-8 and Amendment 4 D3 to match the expiry worker: the key's creator, and
  the tenant's current admins only when the creator is no longer an admin. The Q-8 decision is unchanged.
- R6's cleared-flag list is for tenant admins.
- abmish accepted Q-1's residual on 2026-12-25 ([PR #1615 comment](https://github.com/TinyPhi/OpenWind/pull/1615#issuecomment-8070311971)); recorded in Q-1 and in Amendment 4's
  Consequences.

## Review round 3 (2026-12-26)

- Dates: the owner answered Q-7 and Q-8, and review rounds 1 and 2 happened, on 2026-12-25; the spec, the
  Amendment 4 draft and this log said 2026-12-26 by mistake. Corrected.
- New owner question Q-9: who is told when a flag is cleared for a service key with no recorded creator (the
  expiry worker skips those). Proposed: the tenant's current admins. It gates T4's notice only.
- Review of #1650: the Amendment 4 draft no longer points at the open Q-9; its placing steps say to settle Q-9
  first. The specs README row says Q-9 is open.

## Not done

- A human places ADR-002 Amendment 4. The matching lines for Q-1 and Q-7 in ADR-012 Amendment 2 C2 and the
  contract's D9, R6 and V6 were placed in #1614.
- `integration-contract.md` and `docs/decisions/` are unchanged.
