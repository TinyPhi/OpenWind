# Draft: ADR-002 Amendment 2, evidence on a closing transition

> Agent-drafted text for a human to place in `docs/decisions/ADR-002-workflow-engine.md` and accept
> (`docs/decisions/README.md`: agents draft, humans place and accept). ADR files are protected from
> agent edits, so the text lives here until then. Delete this file in the PR that places it.

status: draft, **ready to place as Proposed.** The owner signed off [evidence-on-close](evidence-on-close.md) on
2026-12-25, decided it is ADR-level and answered its Q-2 to Q-6; the decisions below match those answers.
created: 2026-12-25
updated: 2026-12-25
spec: [evidence-on-close](evidence-on-close.md) (#1593, part of #1505)

Numbering: ADR-002 has Amendment 1 (2026-12-08). This is Amendment 2. Amendment 3 is the SLA warning
point ([adr-002-amendment-3-draft](adr-002-amendment-3-draft.md)). If another amendment is placed
first, renumber both and their references here, in the two specs and in `docs/specs/README.md`.
Amendment 4 is transition outcomes (`adr-002-amendment-4-draft.md`, PR #1615). Place 2, 3 and 4 together in one
PR, in that order, so the numbers cannot collide.

## How to place it (once decided)

1. Append the section below to the end of ADR-002, after Amendment 1.
2. In ADR-002's header, change **Amended by:** to
   `Amendment 1 (2026-12-08); Amendment 2 (<date>, Proposed), at the end of this document`
   (add Amendment 3 the same way if it is placed in the same PR).
3. In `docs/decisions/README.md`, change ADR-002's **Amended by** cell from `Amendment 1` to
   `Amendments 1, 2 (2 Proposed)`, and add a row to the decisions log for the placement.
4. Optional, the human's call: add a one-line note to ADR-015's erasure section:
   `> **Note (<date>).** ADR-002 Amendment 2 (Proposed) sets which evidence on a closed work item a user erasure removes.`
5. Run `pnpm check-adr-references`.
   Then check the placed text against this draft at the approved commit: the placed section must match
   the draft's section below word for word, apart from `<date>` (for example
   `git show <approved-sha>:docs/specs/adr-002-amendment-2-draft.md` and diff the section).
6. Change the spec's `adr:` line and Q-2 to point at the placed amendment, and delete this file.

---

## Amendment 2 (<date>): evidence on a closing transition

**Status:** Proposed. Drafted from the evidence-on-close spec (#1593, part of #1505). Nothing here is
built. The build touches routes, files and erasure, so it gets `/security-review`.

**Amends:** the transition execution model (a new guard: a closing transition can require evidence),
and adds a rule to how user erasure treats one kind of record. It depends on the work item's
`closed_at` from ADR-012 Amendment 2 C1 and does not change ADR-015's erasure policy (30 days) or its
pseudonymisation of actor references.

### Context

The integration contract (`docs/specs/integration-contract.md`) puts "evidence accepted" on the
OpenWind side of the boundary: OpenWind holds the decision and what it was made on. Today a
transition can require a comment and can be gated by conditions, but nothing lets a workflow ask for
proof before a work item closes, and nothing keeps that proof with the decision. Facts checked on
2026-12-25:

- A terminal state is `workflow_states.is_terminal`.
- Files go through `@platform/files`: tenant-scoped local storage with an asynchronous ClamAV scan.
- `workflow_events` is append-only (WE-02, Amendment 1); the audit log is append-only.
- A service key cannot make a transition into a final step (PR #1567), so today the person making a
  closing transition is always a person.

### Decision E1 — a closing transition can require evidence

A closing transition is any transition into a terminal state. A workflow declares, per closing
transition, which evidence it requires: none, any one kind, or one named kind (`file`, `link`,
`reference`), and whether a link needs a file copy. The rule is checked in the transition's guard
sequence, inside the transition lock, after the conditions. A call that does not meet it returns 422
and changes nothing. `getAvailableTransitions` reports the rule, so the UI can ask for it first.

The rule cannot be gone around. A workflow whose closing transitions carry an evidence rule refuses a
direct state write, as a workflow with an actor rule does today (`state-write-lock.ts`), so its records
move only by a transition or the override. An automation's `transition` action is held to the rule like
any other call: without evidence it fails, and the failure is in the rule's run history. The admin
state override of Amendment 1 does not run the rule: it stays the one audited exception path, made by
an admin person with a reason, and such a close is self-reported, not evidenced (spec Q-9 to Q-11).

- A `file` must be an attachment of the same tenant and work item that `isServableScanStatus`
  (`@platform/files`) accepts: `clean`, or `unscanned` where the deployment has scanning off (spec Q-8).
  A file whose scan has not finished, failed or was deleted is refused with 422 (spec Q-3).
- A `link` is an `https://` URL that OpenWind stores and never requests. A rule can require a file
  copy with it; only the copy captures the page.
- A `reference` is a string of at most 256 characters.

Each accepted item records who gave it, who accepted it (the actor of the transition, so the acceptor
is always the person who closed the work item: a service cannot close and an automation cannot pass
the rule), when, and on which transition; a file also records its SHA-256. The transition's audit entry carries the item's
id, kind, hash and who and when, never a link's URL or a reference's string, so the append-only audit
log never needs an edit for erasure. The outbound `work_item.transitioned` does carry them, so they
are listed in the tenant's outbound personal-data register (integration contract T21) before it is
sent, and a delivered copy cannot be recalled.

### Decision E2 — evidence is immutable, and erasure removes it by a narrow rule

Accepted evidence cannot be edited or removed by a user or a service through any API, the file
delete route included. Only user erasure, tenant purge and one operator path remove its content.

OpenWind cannot read a file to tell whether it shows a person, so a user erasure removes the content
of an evidence item only where the erased person gave it or an admin flagged the item as holding that
person's data. Being the work item's assignee, the closing transition's actor or the item's acceptor
does not remove it; those references are pseudonymised as ADR-015 already does (spec Q-7). A file's giver is the person who uploaded it, not whoever passes its
id; a link's or reference's giver is the person who closed, since they are given in that call. So
erasing a closer removes the links and references they typed at close, which is intended, and keeps
files that others uploaded (spec Q-12). Each removed item keeps a tombstone (hash, accepted time, transition, "erased
on <date>") that never names the erased person. A link is removed outright. A tenant purge removes all
evidence content in the tenant.

The admin flag must be set before the person is erased; once they are erased nothing links the item
to them. The erasure runbook makes flagging a step before erasure, and the erasure screen asks for
it. For an item found later, a platform operator removes it by hand, with the same tombstone and
the reason in the platform audit log. Only a person with the
admin role may set or clear the flag, never an API key, and each change is audited (spec Q-4).

**The trade-off, recorded on purpose.** Evidence on work a person was merely assigned to, performed or closed
is kept as the tenant's business record, often under a retention duty. The cost is that such evidence
can still show the person (a photo, a signature) until an admin flags it. The gain is that one
erasure request cannot wipe the records of every job the person held, other people's data and
dispute evidence included.

### Consequences

- Positive: outside the audited admin override, a workflow can close only with proof, and the proof
  stays with the decision; the
  trust-levels spec can tell an evidenced close from a self-reported one.
- Negative: erasure depends on an admin flagging evidence in time; the operator path is manual.
- Neutral: WE-02's append-only guarantee is unchanged. Evidence is not part of `workflow_events`
  history; a reopen by the Amendment 1 override does not remove it (spec Q-6).
- Evidence given where the rule requires none is kept under the same rules (spec Q-5).
