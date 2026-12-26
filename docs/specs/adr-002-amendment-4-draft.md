# Draft: ADR-002 Amendment 4, transition outcomes and the deciding transition

> Agent-drafted text for a human to place in `docs/decisions/ADR-002-workflow-engine.md` and accept
> (`docs/decisions/README.md`: agents draft, humans place and accept). ADR files are protected from
> agent edits, so the text lives here until then. Delete this file in the PR that places it.

status: draft, **ready to place as Proposed.** The owner signed off [transition-outcomes](transition-outcomes.md)
on 2026-12-25, decided it is ADR-level (its Q-6) and answered Q-1 to Q-8; the decisions below
match those answers.
created: 2026-12-25
updated: 2026-12-26
spec: [transition-outcomes](transition-outcomes.md) (#1592, part of #1505)

Numbering: ADR-002 has Amendment 1 (2026-12-08), and Amendments 2 (evidence on close) and 3 (SLA warning
point), placed as Proposed in #1627. This is Amendment 4. If another amendment is placed first, renumber this
one and its references here, in the spec and in `docs/specs/README.md`.

## How to place it (once decided)

1. Settle the spec's Q-9 first (who is told when a flag is cleared for a key with no recorded creator).
   If the answer adds recipients for that case, add them to D3's notice sentence before placing.
2. Append the section below to the end of ADR-002, after the last placed amendment.
3. In ADR-002's header, add `Amendment 4 (<date>, Proposed)` to **Amended by:**.
4. In `docs/decisions/README.md`, add 4 to ADR-002's **Amended by** cell (marked Proposed), and add a row to
   the decisions log for the placement.
5. Nothing to change outside ADR-002: ADR-012 Amendment 2 C2 and the integration contract's D9, R6 and V6
   already say that an unlabelled transition into a terminal state is deciding (D2 below) and that no
   transition into a terminal state is service-permitted, whatever its outcome (D3) (placed in #1614).
6. Run `pnpm check-adr-references`.
7. Change the spec's `adr:` line and Q-6 to point at the placed amendment, and delete this file.

---

## Amendment 4 (<date>): transition outcomes and the deciding transition

**Status:** Proposed. Drafted from the transition-outcomes spec (#1592, part of #1505). Nothing here is
built. The build touches a workflow config table, the audit path and the service-key guard, so it gets
`/security-review`.

**Amends:** the transition model (a transition may declare what it means) and the definition every
decision rule reads. It does not change the transition guard sequence, the transition lock, or WE-02's
append-only history.

### Context

A transition is a move between two states; nothing says that a move into `rejected` is a rejection. The
integration contract (R6, R7, D9, R17) and ADR-012 Amendment 2 C2 need to tell a decision from any
other move, and until now they read "into a terminal state" as a stand-in. Facts checked on 2026-12-25:

- A terminal state is `workflow_states.is_terminal`.
- `workflow_transitions.service_permitted` (migration 0191, PR #1567) is false by default, and the engine
  refuses a service on any transition into a terminal state, on save and at run time
  (`SERVICE_NOT_PERMITTED_TERMINAL`).
- Bulk state changes and the Amendment 1 state override move a work item without naming a transition.

### Decision D1 — a transition may declare one outcome

A transition may declare one of five outcomes: `approved`, `returned`, `rejected`, `cancelled`,
`completed`, or none. The set is fixed by the platform. Any outcome may sit on any transition; there is no
pairing check against the target state. The outcome is configuration, never inferred from a state's name.
Changing it is audited. A transition records the outcome it ran with, and editing the workflow never
rewrites what was recorded.

### Decision D2 — one definition of a deciding transition

A transition is deciding when its outcome is `approved` or `rejected`, or when it goes into a terminal
state and declares no outcome. A workflow makes a terminal transition non-deciding by labelling it
`completed` or `cancelled`. The workflow engine works this out in one place and returns it on read; every
rule that depends on a decision reads it. A bulk state change or a state override is deciding if any of
the workflow's transitions between the same two states is deciding.

### Decision D3 — an outcome never widens what a service may do

No transition into a terminal state is ever service-permitted, whatever its outcome, and no deciding
transition is either. A save that sets a deciding outcome on a flagged transition clears the flag, is
audited, and notifies the API key expiry notice's recipients for each service key that holds
`transition` (the key's creator, and the tenant's current admins only when the creator is no longer an
admin); a save that sets a
deciding outcome and the flag together is refused with 422. Each tenant's admins can list the transitions
flagged service-permitted, and those cleared, with when and by whom.

### Consequences

- Positive: reports, events and decision rules can rely on what a transition means instead of on state
  names; a workflow that declares nothing stays safe, because an unlabelled terminal move is deciding.
- Negative: labelling a terminal transition `completed` or `cancelled` takes it out of the version check
  for source-linked work items. One admin label decides that; it is audited, and the reviewer (abmish)
  accepted it as a residual on 2026-12-25 ([PR #1615 comment](https://github.com/TinyPhi/OpenWind/pull/1615#issuecomment-8070311971)), as for non-terminal steps before.
- Neutral: WE-02's append-only history is unchanged; the outcome is a new field on new events.
