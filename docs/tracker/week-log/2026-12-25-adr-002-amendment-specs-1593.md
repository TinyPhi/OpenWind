## 2026-12-25 — Evidence on close, trust levels and the SLA warning point, reviewed for sign-off (#1593, #1594, #1596)

**Session type:** Docs (spec)
**Issues:** #1593, #1594, #1596 (part of #1505)
**Branch:** `claude/plat-1593-adr-002-amendment-specs-d59dbf`

### Done

- `/spec-review` on `docs/specs/evidence-on-close.md`, `docs/specs/trust-levels.md` and
  `docs/specs/sla-warning-point.md`. Blockers fixed in the specs; what needs the owner is in each spec's Questions
  table with a proposed answer. None is signed off: sign-off is the owner's.
- `docs/specs/adr-002-amendment-2-draft.md` (evidence on a closing transition) and
  `docs/specs/adr-002-amendment-3-draft.md` (SLA warning point), both to be placed by a human as Proposed, with "How
  to place it" steps. Rows in `docs/specs/README.md`. Nothing under `docs/decisions/` was edited.

### Good to know

- **Breaches are not rescheduled when `sla_hours` changes.** The SLA warning draft asked for warnings to be
  rescheduled on an edit; that would make warnings behave unlike breaches. It is now sla-warning-point Q-1.
- **A file's malware scan is asynchronous**, so evidence given while a scan is pending needs a rule
  (evidence-on-close Q-3, proposed: refuse with 422).
- **The audit entry never carries a link's URL**, so erasing evidence never edits the append-only audit log
  (evidence-on-close V3).
- **trust-levels is not an ADR-002 amendment.** It adds no transition rule; whether it needs any ADR text is its Q-1.
- ADR-002 Amendment numbers 2 and 3 are claimed here; another bucket that needs an ADR-002 amendment takes 4.

### Owner decisions (2026-12-25, in conversation)

- evidence-on-close Q-3 to Q-6: an unscanned file is refused with 422; only an admin person sets the erasure flag;
  evidence given where none is required is kept but does not make a close `evidenced`; a reopen keeps the first
  close's evidence.
- trust-levels Q-1 to Q-5: no ADR text; `trustLevel` plus `sourceConfirmed: boolean`; automation and override
  closes are `self-reported`; a reopen keeps the level.
- sla-warning-point Q-1 to Q-4: warnings follow breaches on an edit; the warning point is a percentage of
  `sla_hours` (1 to 99), not minutes; a late warning is skipped once its breach time has passed; it is an automation
  trigger, with notifications through rules.
- Still open: evidence-on-close Q-2 and sla-warning-point Q-5 (ADR-level, drafted as Amendments 2 and 3), and the
  sign-off of each spec.
- Later the same day the owner decided both open questions (evidence on close and the SLA warning point are
  ADR-level) and signed off all three specs: they are `approved`, and Amendments 2 and 3 are ready for a human to
  place as Proposed.

### PR #1616 review fixes

- M-1: the acceptor is always the person who closed the work item, so erasure no longer removes evidence for being
  its acceptor; only the uploader or giver and the admin flag are reasons (owner, evidence-on-close Q-7). Spec and
  Amendment 2 changed together.
- G-1 and S-2: link and reference fields go in the outbound personal-data register (T21) before they are sent; the
  erasure runbook says delivered copies can't be recalled and makes flagging a step before erasure.
- G-2: `unscanned` evidence is accepted only where scanning is off (owner, Q-8, matching next-steps O1).
- G-3 and G-4: a reopened work item keeps its level but leaves the closed-work count; a `sourceDone: false` after close
  shows in the timeline (owner, trust-levels Q-6).
- S-1 and S-3: Amendment 3 computes the warning time with the breach's function; both drafts gain a placement check.

### Second-round review fixes (abmish, and the re-review of `60f250d2`)

- The evidence rule can no longer be gone around: a workflow with one refuses direct state writes (bulk state), an
  automation's transition is held to it, and the admin override is the one audited exception, closing as
  `self-reported` (owner, evidence-on-close Q-9 to Q-11).
- "Gave" is defined: a file's giver is its uploader, a link's or reference's giver is the closer (owner, Q-12).
- The scan check uses `isServableScanStatus`, with a `deleted` fixture; Q-3's wording matches Q-8.
- The drafts say Amendments 2, 3 and 4 (#1615) are placed together in one PR. Repointing the ADR-012 Amendment 2
  draft references waits for #1614 to merge.
