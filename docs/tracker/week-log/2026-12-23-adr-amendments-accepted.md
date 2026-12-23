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
- The reviewer's suggestions on the four merged PRs (#1457, #1458, #1459, #1461) were collated and assessed.
  The ones that close a real gap are folded into the amendments before they take effect:
  - ADR-017: a target set above `max` writes `OVER_MAX` and no record; title variables are limited to `public` and
    `internal` fields; the target filter is evaluated tenant-wide; a stalled fire is safe to re-run; the
    no-catch-up alert is for rules with a target only.
  - ADR-022: undeclared outbound actions are refused by the lint; the apply names a tenant admin as owner; the apply
    entry is also written to the tenant's `admin_audit_log`; schedule rules count from the apply time.
  - ADR-026: a refusal never repeats a cell's value for a `pii` or `financial` column; `minRows` has an example;
    the delete-and-re-add case is a test.
  - ADR-012: the audit actor id is `service:<id>` with the key id in the details; a service cannot be an assignee; the
    service contact should be a role mailbox; the code that reads `created_by` as a person is listed.
- Five questions raised in review (ADR-017 B-3 and B-4, ADR-022 Q-3, ADR-026 Q-A4, ADR-012 Q-A4) were answered by
  the owner the same day ([comment](https://github.com/TinyPhi/OpenWind/pull/1465#issuecomment-8005679087)) and are
  folded into the texts: a cap on `MISSED` rows per claim and a fire time budget, upgrade of unchanged pack rows by
  stable key, `admin` only for locked cells, and the secret-manager rule for service keys.

### Good to know

- B-2 was answered on the understanding that the `MISSED` rows are bounded. They are not: one row is written per
  missed fire. B-3 settles it with a cap per claim.
- Nothing is built for any of the four. Each build still needs its own plan, and the ADR-012 build needs
  `/security-review`.
- ADR-020 Amendment 1, ADR-025 Amendment 1 and ADR-030 are in a separate PR, with the reviewer's suggestions on
  #1460, #1462 and #1464 folded in the same way.
- Not folded in, by choice: the merge-order note on #1454 (moot once merged); an optional source-IP allow-list and a
  mint notice for service keys (left out of the amendment by the owner's answer to ADR-012 Q-A4).

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. Docs only, so no typecheck, lint or tests.
