# 2026-12-27 — DPDP compliance ADR draft (ADR-034), proposed

**Track:** none (compliance; cuts across 3A, 3D, 3E and 3G). Tracking issue #1707; number 034 claimed there.

## Done

- `docs/specs/adr-034-draft-dpdp-compliance.md`, status Proposed: a review of the DPDP Act 2023 and the DPDP Rules 2025,
  written in counsel's role and marked as not legal advice.
  - Legal review: 30 findings (L1–L30), each with the provision, what it requires, what OpenWind must support, the
    risk and the decision that closes it.
  - Six points of interpretation for counsel (I1–I6), for example how the Rule 8(3) one-year log floor meets erasure.
  - 16 decisions, and a phased plan to the 13 May 2027 commencement, with staffing stated.
- Rule text checked on 2026-12-27 against a reproduction of the Rules; the Gazette was not fetched.
- Review round on #1703 (PrabhuVijit's review and abmish's):
  - Number 034 claimed on #1707, which also carries the 13 May 2027 date to check once.
  - Both accepters named under #1690, with who writes each amendment; ADR-001 (Amendment 1) added to the amended ADRs.
  - Record erasure and the history clean-up now work within the event-log protections (migrations 0147 and 0148).
  - L13 no longer says customers are in breach before the rule applies; backups get a maximum window.
  - The sealed-log role, the year of app logs, and the reversal of recently accepted 90-day values are spelt out.
  - The codebase gap analysis was taken out of the public draft and is held by the accepters.

## Not done

- Accepting it needs human-written amendments to ADR-001, ADR-005, ADR-012, ADR-015 and ADR-019, and both accepters.
- Counsel review of every point marked _(counsel)_, and of I1–I6.
- `docs/decisions/README.md` still names 034 as the next free number; the owners update it when placing the ADR.
- No implementation issues filed; each decision gets its own issue once the ADR is accepted.
