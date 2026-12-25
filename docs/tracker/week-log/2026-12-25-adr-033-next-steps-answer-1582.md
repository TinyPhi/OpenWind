# 2026-12-25 — ADR-033, the next-steps answer (#1582)

**Track:** 3H (cross-functional workflow visibility); found in the #691 walk-through.
**Decision:** owner, 2026-12-25: a required file field is filled only by a `clean` file of the record (and `unscanned` where scanning is off);
a required line-items field needs at least one row; a caller with none of the workflow's acting roles sees the state and "waiting on someone else"
only; the ADR amends ADR-006 through a short Amendment 2.

## Done

- ADR-033 added, and accepted by the owner on 2026-12-25 (approval of the pull request is acceptance). It records one engine answer
  (`GET /entities/:id/next-steps`), stable reason codes, the caller-only visibility rules (no on-behalf-of parameter, no reason code in a
  notification, one fixed answer for a condition on an unreadable field, a reduced view for a customer), the one rule for "this required field
  is filled", and that the answer and the execution never disagree.
- ADR-006 gains Amendment 2 and an "Amended by" line: the answer reports the access model and does not change it, and known gap 1 stays an
  accepted limitation.
- The ADR index gains the ADR-033 row and a routing row; the next free number is 034.

- The review on #1624 added the sixth scan status (`deleted`), tied the file rule to `isServableScanStatus`, named the open records the behaviour
  change refuses, and linked Q3 to evidence-on-close Q-8. The owner chose, on 2026-12-25, that a caller sees only the steps their role can
  take; a step blocked only by a missing role is folded into "waiting on someone else" (Decision 3), and ADR-006 Amendment 2 says the same.

## Verified

- `getAvailableTransitions` and `executeTransition` in `packages/workflow-engine/src/engine.ts`: the guard order, the type-blind required-field
  check, and that a failed condition is always refused as `CONDITION_NOT_MET`.
- `apps/api/src/routes/entities/list-transitions.ts`: the `roles` query only narrows to the caller's own roles.
- The file scan statuses are `pending`, `clean`, `quarantined`, `scan_failed` and `unscanned` (`packages/db/src/schema/platform.ts`,
  `apps/worker/src/av-scan.ts`).

## Not done

- No code in this pull request. The build follows the next-steps spec (pull request #1583) after acceptance.
- The next-steps spec (R1, R7, V7) follows the "only steps their role can take" rule in a follow-up pull request after ADR-033 is accepted.
