## 2026-12-23 — ADR clean-up, form-only (all 29 ADRs)

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-api-cluster-cleanup`

Every ADR was read in full against the code and the tracker. No word of a Context, Decision or
Consequences section changed. The edits are form-only, and the README now has a "Form-only edits"
table that logs each one.

### Done

- Question tables became one block per question, with a status line and an owner or a trigger on
  every open one (ADR-001, 002, 003, 004, 005, 006, 007, 008, 009, 010, 011, 012, 013, 014, 016,
  017, 018, 019, 020, 021, 023, 025, 026, 027, 028, 029). ADR-015, 022 and 024 needed none.
- The historical "Implementation status" and "Implementation plan" lists in ADR-007 and ADR-023 were
  replaced by a pointer to the tracker. The old text is in git history.
- Dated notes mark statements that no longer match the code, for example the module-version table
  (it exists, migration 0182), the closed #1247 and #1248, the unbuilt formula evaluator, and the
  two `docs/specs/` files that are now on `main`.
- The owner decisions taken in conversation on 2026-12-23 are recorded in the ADR text and in the
  README's owner-decisions table. The README also lists what still waits on the owner.

### Good to know

- The decisions were taken in conversation; the dated PR comment that the README rule asks for is
  posted on this PR and linked from the README.
- Nothing here starts a track. ADR-018's first slice, ADR-012's service key, ADR-025's SMS path and
  the ADR-016 addendum's status line each still need a human-written amendment or a separate PR.

### Verification

- `pnpm exec prettier --check docs/decisions/*.md`: pass.
- `pnpm check-adr-references`: pass (29 ADRs, no dead references).
- A word-loss check per file: only table labels, ID tokens and the two removed lists differ.
- Not run: typecheck, lint and tests (docs only).
