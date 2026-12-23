## 2026-12-23 — Two amendments accepted on approval: ADR-012 and ADR-022; two held

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/adr-amendments-accepted`

The owner decided on 2026-12-23 that approval is acceptance. ADR-022 Amendment 2 and ADR-012 Amendment 1,
approved and merged in #1458 and #1461, are therefore accepted as written. The status change is this separate PR,
as the decision log requires, and the owner's answers to their open questions are folded into the text.

The ADR-017 addendum (#1457) and ADR-026 Amendment 2 (#1459) were approved the same way but are **not** accepted
here. On 2026-12-24 the owner decided that OpenWind runs the process and a domain product holds the thing and its
evidence. Group schedule rules and a locked column with row conditions were drafted for the inspection spec, and
under that line they are not built in OpenWind unless a customer with no source system, or a second pack, needs
them. Accepting an amendment is the signal to build it, so both stay Proposed, unchanged, in the README's waiting
table.

### Done

- ADR-022 Amendment 2 and ADR-012 Amendment 1 are now Accepted, each linking the owner's decision comment and the
  recorded answers.
- Their open questions are marked answered, and the answers are written into the decisions they change: the dry
  run and second reviewer, and upgrade of unchanged pack rows by stable key (ADR-022); the service table, 12-month
  lifetime, inert mentions and the secret-manager rule (ADR-012).
- The two waiting rows are removed from the README, the index rows name the amendments, and one dated decisions row
  is added. The waiting rows for the ADR-017 addendum and ADR-026 Amendment 2 now say they are held.
- The reviewer's suggestions on #1458 and #1461 were collated and assessed. The ones that close a real gap are folded
  in before the amendments take effect:
  - ADR-022: undeclared outbound actions are refused by the lint; the apply names a tenant admin as owner; the apply
    entry is also written to the tenant's `admin_audit_log`; schedule rules count from the apply time.
  - ADR-012: the audit actor id is `service:<id>` with the key id in the details; a service cannot be an assignee; the
    service contact should be a role mailbox; the code that reads `created_by` as a person is listed.

### Good to know

- The owner's answers on the two held amendments (ADR-017 B-1 to B-4, ADR-026 Q-A1 to Q-A4) are recorded in comments
  on #1457, #1459 and #1465 and are not written into the ADR text, which stays as merged. The reviewer's suggestions
  for those two, listed in the earlier update comment on #1465, are no longer in the text either.
- Nothing is built for either accepted amendment. Each build still needs its own plan, and the ADR-012 build needs
  `/security-review`. The builds are tracked by #1473 (ADR-012) and #1474 (ADR-022).
- ADR-020 Amendment 1, ADR-025 Amendment 1 and ADR-030 are in a separate PR, with the reviewer's suggestions on
  #1460, #1462 and #1464 folded in the same way.

### Verification

- `prettier --check` and `pnpm check-adr-references`: pass. Docs only, so no typecheck, lint or tests.
