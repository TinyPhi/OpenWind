# 2026-12-27 — DPDP compliance ADR draft (ADR-034), proposed

**Track:** none (compliance; cuts across 3A, 3D, 3E and 3G). No issue filed yet; the ADR number is not claimed.

## Done

- `docs/specs/adr-034-draft-dpdp-compliance.md`, status Proposed: a review of the DPDP Act 2023 and the DPDP Rules 2025
  against the codebase, written in counsel's role and marked as not legal advice.
  - Legal review: 30 findings (L1–L30), each with the provision, what it requires, the current state with evidence,
    the risk and the decision that closes it.
  - Six points of interpretation for counsel (I1–I6), for example how the Rule 8(3) one-year log floor meets erasure.
  - 24 codebase gaps (G1–G24), each traced to the legal findings.
  - 16 decisions, and a phased plan to the 13 May 2027 commencement.
- Rule text checked on 2026-12-27 against a reproduction of the Rules; the Gazette was not fetched.

## Not done

- The number 034 must be claimed on a tracking issue before the ADR is placed in `docs/decisions/`; ADR files are the
  owner's to write.
- Accepting it needs human-written amendments to ADR-005, ADR-012, ADR-015 and ADR-019.
- Counsel review of every point marked _(counsel)_, and of I1–I6.
- No implementation issues filed; each decision gets its own issue once the ADR is accepted.
