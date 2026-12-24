## 2026-12-24 — the inspection spec reshaped to a small review pack

**Session type:** Spec
**PR:** the one that carries this file
**Branch:** `docs/PLAT-inspection-review-pack-reshape`

Docs only. No code, no migration, no ADR. The line decision (option B, recorded on #1465) puts the capture of a
check in the product that does the check and keeps the review in OpenWind. This is the follow-up PR that
decision called for.

### Done

- `docs/specs/inspection-module.md` rewritten from a full capture module (19 gaps, 22 tasks) to a review pack:
  one entity type, one workflow (start and submit are service-permitted, approve and return are a person's),
  the summary of the result as the contract's declared copied fields, and the outcome sent back as an event.
  It leans on the integration contract (#1484) instead of restating it. A new section M says where each item
  of the first version went.
- `docs/specs/inspection-module-engine-proposals.md` keeps P4 (solution packs, #1474), P5 (worker scoping and
  the assignee condition) and P6 (the catalogue entry). P1, P2 and P3 are removed; the text is in git history.
- Three generic gaps filed: [#1514](https://github.com/TinyPhi/OpenWind/issues/1514) worker scoping (G12),
  [#1515](https://github.com/TinyPhi/OpenWind/issues/1515) enforced read-only fields and stamped times (G14),
  [#1516](https://github.com/TinyPhi/OpenWind/issues/1516) an assignee condition (G15). They are built either
  way, so the pack does not wait on them. G13 stays #1474.
- The `docs/specs/README.md` row says what the spec is now.

### Decided

- **P1 and T19 (file metadata) are dropped too.** The TODO's list of what to drop named P2, P3 and tasks T9, T17
  and T20, but the line decision's own table lists file metadata as not built in OpenWind. I followed the
  decision. If OpenWind is to keep a copy or hash of the evidence it accepts (Vijit's addition), that is Q-1 in
  the spec, and the retention and counsel questions come back with it.
- **T20 and T21 are gone, T11 is new.** The ADRs T20 asked for were withdrawn or are not needed. T11 is the
  owner's one remaining ADR task: reword ADR-020 Amendment 1's inspection row and write the line ADR.

### Not done

- ADR-020 Amendment 1's inspection row is not reworded: ADRs are human-written. The row still describes the
  first version.
- The spec has not had its `/spec-review` yet (T1). Its tasks stay `todo`, and nothing is scheduled.
