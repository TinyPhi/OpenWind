## 2026-12-24 — Integration contract: the four non-blocking review follow-ups

**Session type:** Docs
**PR:** the one that carries this file
**Branch:** `docs/PLAT-1506-contract-followups`

The final review of PR #1484 left four small spec points. This closes #1506.

### Done

- **G-6, `docs/specs/evidence-on-close.md` R3 and T4:** OpenWind cannot read a file to decide whether it holds a
  person's data, so erasure now follows a rule the build can apply. It removes the evidence content on work items
  where the erased person is the assignee, the `performedBy`, or the person who accepted the evidence, plus any item an
  admin flagged, with a tombstone for each. R3 has a check per case, and one for a person with none of these roles.
- **S-10, `docs/specs/integration-contract.md` D5 and R13:** a timestamp-derived `sourceRevision` more than 5 minutes
  ahead of server time is refused at the inbound mapping and recorded as a failed delivery on health. The admin
  revision reset (R5) stays for a runaway that gets past the check.
- **S-11:** the five split-out specs (`transition-outcomes`, `evidence-on-close`, `trust-levels`,
  `stale-work-check-in`, `sla-warning-point`) name the contract's owner (PrabhuVijit) and reviewer (abmish) in their
  header and in their `docs/specs/README.md` row.
- **S-12:** the residual accepted in D9, and its copy in C2 of `adr-012-amendment-2-draft.md`, now name abmish and
  link the PR #1484 comment that accepted it (point 3).

### Good to know

- The R3 rule still needs an ADR-002 amendment (evidence-on-close Q-2), written by a human. #1505 tracks it.

### After review (abmish, PR #1522)

- **G-6 narrowed, by the owner's decision.** The first rule erased all evidence on any work item where the person
  was the assignee, `performedBy` or acceptor, which would wipe business records under a retention duty. R3 now
  erases only items the person uploaded or gave, or accepted, plus admin-flagged items; the assignee and
  `performedBy` stay as pseudonymised names in the audit trail. R2 records the uploader, which the rule needs. The
  R3 checks, T4 and Q-2 (the retention trade-off, for the human-written ADR-002 amendment) match.
- **S-10:** R13 says the 5-minute limit is fixed in code, not a setting.
- **Self-review S-1:** an R3 check says the admin flag is the flagged person's data too, so erasing them
  removes the flag with the content, and the tombstone does not name who was flagged.
