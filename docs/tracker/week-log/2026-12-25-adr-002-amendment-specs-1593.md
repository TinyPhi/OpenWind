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
