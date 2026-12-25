# 2026-12-25 — vendor approval live walk-through passes (#691)

**Track:** 3H (Phase 1). **Spec:** `docs/specs/vendor-approval.md` §B.

## Done

- Ran the #691 checklist end to end on a fresh stack on `main`, through the admin-ui with real Zitadel logins for
  `itSecurity`, `legal`, `financeApprover` and `owAdmin`. T12 is now done; the spec records the result.
- Brightline went Draft to Approved across three users. Northwind went to Final Approval and Finance rejected it, with
  the reject dialog refusing an empty comment.
- Every entry into a review state wrote a delivered 48 h `workflow.sla_scheduled` row and a delayed job in Redis, with
  no job-id errors, which confirms the #1486 and #1495 fix on a real record.

## Not done

- Not exercised live: the prior-actor rule with one user trying a second step, a reject at IT Security or Legal, and an
  SLA breach firing after 48 h. The engine tests cover them.
- Two usability findings stay open: the record page does not say what is missing or why an action is absent (#1582,
  spec in #1583), and a preview fetch is logged as a download (#1580).
