## 2026-12-24 — a seed-change block in the PR template (ADR-020 OQ-4)

**Session type:** Chore
**PR:** the one that carries this file
**Branch:** `chore/PLAT-adr-020-pr-template-seed-change`

ADR-020 OQ-4 was accepted on 2026-12-23: until #673 has a mechanism, a PR that changes a module's seed
says how installed tenants receive the change. The template had no such block, so the rule lived only in
the ADR.

### Done

- `.github/pull_request_template.md`: an "If this PR touches `modules/*/seed/`" block with two checkboxes.
  It asks how installed tenants receive the change (a backfill, or "new installs only"), and whether
  re-running the seed resets tenant-edited states or transitions. It is not a workflow file.

### Good to know

- ADR-020 OQ-4 still reads "the PR-template line is not yet added". ADRs are human-written, so that sentence
  is for the owner to update.
- The CI guardrail the ADR also mentions (`scripts/check-contribution-guardrails.sh`) is left to a human, as
  the ADR says: it runs from a workflow file.
