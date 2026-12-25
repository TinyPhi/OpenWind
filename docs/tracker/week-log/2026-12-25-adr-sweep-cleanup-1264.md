# 2026-12-25 — ADR sweep: record-keeping and closed questions (#1264)

**Track:** cross-cutting (the ADR set); no track row changes.
**Decision:** owner, 2026-12-25, after the sweep report: apply the form-only fixes, the register and the missing Waiting rows;
accept ADR-018 OQ-1 and OQ-2 as proposed; add an Amendment 1 to ADR-019 that records its in-place edit; close ADR-003 EV-04 and
EV-05 and ADR-002 WE-04; answer ADR-033 Q3.

## Done

- The phrase "pending acceptance" is gone from the 2026-09-28 recommendations in 13 ADRs; each block's Status already says where the
  question stands. `Related to` is filled in for ADR-002, 003 and 004. ADR-010 gains its `Amended by` line.
- The historical implementation lists in ADR-011 and ADR-015 are replaced with a pointer (as for the others on 2026-12-23). ADR-018's
  and ADR-020's implementation notes are current (OQ-1 and OQ-2 accepted; #691 closed).
- ADR-002 WE-04 is marked resolved by Amendment 1. ADR-003 EV-04 is closed (no field cap in v1; none exists in the code) and EV-05
  stays open with a trigger. ADR-018 OQ-1 (the gateway fails closed) and OQ-2 (cost in `tenant_usage_daily`) are accepted.
- ADR-033 Q3 is answered: production cannot skip virus scanning, because `packages/config/src/env.ts` refuses `SKIP_AV_SCAN` when
  `NODE_ENV` is `production`.
- ADR-019 gains Amendment 1, which records the 2026-11-02 edit that the header already described.
- The README gains an amendment register (20 entries), four Waiting rows (ADR-002 Amendments 2 and 3, ADR-031 Decision 7, ADR-033 Q1
  and Q2, the ADR-015 register note), corrected Amended-by cells for ADR-017 and ADR-019, one owner-decisions row and one form-only row.

## Verified

- Every status line agrees with the index (script, 33 ADRs); `pnpm check-adr-references` passes.
- Superset wording in `CLAUDE.md` and `docs/client-onboarding.md` already matches ADR-019 and ADR-027, so no separate PR is needed.

## Not done

- #1264 is closed after this merges, with the table in the sweep report as the comment.
- The Area column and one-line live decisions in the index wait for the owner's wording.
- ADR-002 Amendments 2 and 3, ADR-031 Decision 7 and the ADR-015 register note stay with the owner.
