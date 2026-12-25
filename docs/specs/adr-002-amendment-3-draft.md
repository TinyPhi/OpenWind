# Draft: ADR-002 Amendment 3, an SLA warning point

> Agent-drafted text for a human to place in `docs/decisions/ADR-002-workflow-engine.md` and accept
> (`docs/decisions/README.md`: agents draft, humans place and accept). ADR files are protected from
> agent edits, so the text lives here until then. Delete this file in the PR that places it.

status: draft, **ready to place as Proposed.** The owner signed off [sla-warning-point](sla-warning-point.md) on
2026-12-25, decided it is ADR-level and answered its Q-1 to Q-5; the decisions below match those answers.
created: 2026-12-25
updated: 2026-12-25
spec: [sla-warning-point](sla-warning-point.md) (#1596, part of #1505)

Numbering: Amendment 2 is evidence on a closing transition
([adr-002-amendment-2-draft](adr-002-amendment-2-draft.md)). This is Amendment 3. If another
amendment is placed first, renumber both and their references.
Amendment 4 is transition outcomes (`adr-002-amendment-4-draft.md`, PR #1615). Place 2, 3 and 4 together in one
PR, in that order, so the numbers cannot collide.

## How to place it (once decided)

1. Append the section below to the end of ADR-002, after Amendment 2 (or after Amendment 1, renumbered
   to 2, if it is placed first).
2. In ADR-002's header, add `Amendment 3 (<date>, Proposed)` to **Amended by:**.
3. Add a one-line note at the end of the "SLA timer management" section:
   `> **Note (<date>).** Amendment 3 (Proposed) adds an optional warning before the breach, on the same timer path.`
4. In `docs/decisions/README.md`, add 3 to ADR-002's **Amended by** cell (for example
   `Amendments 1, 2, 3 (2 and 3 Proposed)`), and add a row to the decisions log.
5. Run `pnpm check-adr-references`.
   Then check the placed text against this draft at the approved commit: the placed section must match
   the draft's section below word for word, apart from `<date>` (for example
   `git show <approved-sha>:docs/specs/adr-002-amendment-3-draft.md` and diff the section).
6. Change the spec's `adr:` line and Q-5 to point at the placed amendment, and delete this file.

---

## Amendment 3 (<date>): an SLA warning point

**Status:** Proposed. Drafted from the sla-warning-point spec (#1596, part of #1505). Nothing here is
built.

**Amends:** "SLA timer management" (a second timer per SLA-tracked state entry). It does not change
the breach flow.

### Context

Today an SLA is a state's `sla_hours`, counted from entry. On entry `executeTransition` writes a
`workflow.sla_scheduled` outbox row; the SLA scheduler turns it into a BullMQ delayed job; the
breacher writes `workflow.sla_breached` if the instance is still in the state. Nothing warns before
the breach, and an edit to `sla_hours` changes only later entries. The integration contract lists
`work_item.sla_warning` as an outbound event (`docs/specs/integration-contract.md`).

### Decision W1 — a state's SLA can carry one warning point

A state with `sla_hours` may set a warning point, a whole percentage of `sla_hours` elapsed, from 1
to 99 (spec Q-2); the warning is due at entry + `sla_hours` × percentage / 100. Any other value, or a
point on a state with no `sla_hours`, is refused with 422.

### Decision W2 — the warning uses the breach timer's path

The warning time is computed by the same function as the breach time, so if the SLA later gains a
working calendar and pause (ADR-031 Decision 7, Proposed, names that as engine work), the warning
follows it.

On entry into such a state, the engine schedules the warning the same way as the breach: an outbox
row in the transition's transaction, a delayed job with a deterministic job id, and a check inside a
transaction when it fires. If the instance is still in the state, it writes one `workflow.sla_warning`
outbox event with the due time and the time left; otherwise it is a no-op. Leaving the state,
including by the Amendment 1 override, cancels it by the same `cancelPendingSlaTimers` path.

- At most one warning per state entry.
- The event type is added to the outbox poller's allowlist, or the SLA worker claims its own rows, so
  no other consumer claims and drops it (the `workflow.sla_scheduled` bug, see the poller's comment).
  It is an automation trigger, so tenants notify or escalate on it through rules; there is no fixed
  notification (spec Q-4).
- An edit to `sla_hours` or the warning point applies to later entries, as for breaches (spec Q-1).
- Recovery after downtime: a warning whose breach time has passed is skipped; otherwise the breach
  rule applies (fire within 48 h, dead-letter older) (spec Q-3).

### Consequences

- Positive: a team hears before a breach, not only after; the contract's `work_item.sla_warning`
  has a source.
- Negative: one more delayed job per SLA-tracked entry that sets a warning.
- Neutral: the breach flow and its recovery are unchanged.
