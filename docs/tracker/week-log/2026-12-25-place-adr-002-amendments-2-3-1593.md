## 2026-12-25 — ADR-002 Amendments 2 and 3 placed as Proposed (#1593, #1596)

**Session type:** Docs (ADR placement)
**Issues:** #1593, #1596 (part of #1505)
**Branch:** `docs/PLAT-1593-place-adr-002-amendments-2-3`

### Done

- **ADR-002 edits, applied by the owner.** ADR files are protected from agent edits. The agent built the edit as a patch from the drafts at abmish's approved commit `8a11ad9c` (#1616), and the owner applied it:
  - Amendment 2 (evidence on a closing transition) and Amendment 3 (an SLA warning point) appended, dated 2026-12-25, Proposed, word for word from the drafts;
  - the **Amended by** header updated, and the dated note added at the end of "SLA timer management";
  - the ADR-002 **Amended by** cell in `docs/decisions/README.md` updated.
- `docs/specs/adr-002-amendment-2-draft.md` and `adr-002-amendment-3-draft.md` deleted, and their rows removed from `docs/specs/README.md`.
- In `evidence-on-close.md` and `sla-warning-point.md`, the `adr:` lines and Q-2 / Q-5 now point at the placed amendments.

### Next

- Accepting Amendments 2 and 3 is a separate owner decision.
- ADR-002 Amendment 4 (transition outcomes, #1615) is placed the same way once its draft is approved.
