## 2026-12-23 — Four amendments accepted on approval: ADR-012, ADR-017, ADR-022, ADR-026

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-amendments-accepted`

The owner decided on 2026-12-23 that approval is acceptance. The four amendments approved and merged in
#1457, #1458, #1459 and #1461 are therefore accepted as written. The status change is this separate PR, as
the decision log requires, and the owner's answers to their open questions are folded into the text.

### Done

- ADR-017 Addendum (B1 to B3), ADR-022 Amendment 2, ADR-026 Amendment 2 and ADR-012 Amendment 1 are now
  Accepted, each linking the owner's decision comment and the recorded answers.
- Their open questions are marked answered, and the answers are written into the decisions they change: the
  `MISSED` alert recipient and the claim-transaction write (ADR-017), the dry run and second reviewer
  (ADR-022), row removal under a locked column (ADR-026), and the service table, 12-month lifetime and
  inert mentions (ADR-012).
- The four waiting rows are removed from the README, and one dated decisions row is added.

### Good to know

- One new open question: ADR-017 B-3, how many `MISSED` rows one claim may write. B-2 was answered on the
  understanding that the rows are bounded. They are not: one row is written per missed fire.
- Nothing is built for any of the four. Each build still needs its own plan, and the ADR-012 build needs
  `/security-review`.
- ADR-020 Amendment 1, ADR-025 Amendment 1 and ADR-030 are not in this PR: #1460, #1462 and #1464 are
  still open.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. Docs only, so no typecheck, lint or tests.
