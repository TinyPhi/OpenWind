# 2026-12-25 — actor_is_assignee transition condition (#1516)

**Track:** none (workflow-engine; a generic gap found by the inspection spec review, gap G15).
**Decision:** owner, 2026-12-25: build it now.

## Done

- `actor_is_assignee` joins the transition-only actor rules. `ActorContext` gains `assignedTo`, loaded from the
  locked instance, so execution and the available-transitions list use one context. It fails closed for an
  unidentified actor, an unassigned record and a missing context, and is never satisfied under `not`.
- The API's condition schema accepts it as a leaf and still refuses it under `not`.
- Tests: unit tests for the evaluator and the schema; an isolation test against Postgres (assignee allowed,
  everyone else refused including the creator, unassigned record, reassignment, the available list, the role
  gate, another tenant). The positive-path cases fail on the old engine.
- Docs: the segregation-of-duties spec (D2a), the inspection engine-proposals note (P5), the workflow-engine
  context doc.

## Found while building

- #1516 said an admin can be let through by listing the transition's roles. That is not how the engine works:
  roles and conditions are both required. An admin gets in through a second transition between the same states
  with role `admin` and no assignee rule. The spec and the issue now say so.

## Not done

- ADR-006 should state the new rule beside the other actor rules (the issue's done-when). ADRs are the owner's.
- Nothing in a seeded module uses the rule yet; the inspection pack will.
