# ADR-033: The Next-Steps Answer — One Engine Answer to "What Happens Next, and What Is Stopping Me"

**Status:** Accepted (owner, 2026-12-25: approval of the pull request is acceptance)
**Date:** 2026-12-25
**Deciders:** Project owner
**Tracking issue:** #1582 (number claimed there)
**Related to:** ADR-002 (workflow engine, Amendment 1), ADR-004 (config-first), ADR-012 (Amendment 1, service keys), ADR-024
(translations), ADR-026 (line items), ADR-031 (where OpenWind stops)
**Amends:** ADR-006 (Amendment 2 records it)
**Supersedes:** —
**Superseded by:** —

---

## Context

### Problem

The vendor-approval walk-through on 2026-12-25 (#691) showed four things that are one defect. A person at a step they
cannot act on saw no buttons and no reason. A person who could act was told "Required fields are missing for this
transition" with no field marked. A required file field was "filled" by a comment attachment, which never fills it.
And the page showed a blank where an error should be. Each client guesses, because the engine never says what it knows.

Verified on `main` on 2026-12-25:

- `getAvailableTransitions` in `packages/workflow-engine/src/engine.ts` drops a transition whose role or conditions fail
  and returns no reason.
- `executeTransition` checks, in this order, the role, the service permission (ADR-012 Amendment 1), the conditions, the
  required fields, then the required comment. Every failed condition is refused as `CONDITION_NOT_MET`, so a segregation
  rule (ADR-002 Amendment 1) and a field condition look the same.
- A required field counts as filled unless it is `null`, `undefined` or `""`, whatever its type. An empty line-items
  table and a file that is still being scanned both count as filled.
- `GET /entities/:id/transitions` (`apps/api/src/routes/entities/list-transitions.ts`) takes a `roles` query that only
  narrows to the caller's own roles.
- A file's `scan_status` is one of `pending`, `clean`, `quarantined`, `scan_failed`, `unscanned` or `deleted` (the
  soft-delete state) (`packages/db/src/schema/platform.ts`, `apps/worker/src/av-scan.ts`, `packages/files/src/index.ts`).

### Options

|             | A. Leave as it is                          | B. Fix each client                     | C. One answer from the engine                                       |
| ----------- | ------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------- |
| In one line | The page guesses from the transitions list | Each screen repeats the engine's rules | The engine returns one answer and every client renders it           |
| Cost        | None now                                   | A copy of the rules per client         | One endpoint, one shared rule for "filled", one UI component        |
| Risk        | Every new workflow is unexplained          | A copy drifts from the engine or leaks | The answer discloses authorization state, so visibility needs rules |

## Decision

C. The detail and the tasks are in the next-steps spec (pull request #1583); this ADR records the decisions that the
spec depends on.

### Decision 1 — one answer, an additive endpoint

`GET /entities/:id/next-steps` returns the state, who the record is waiting on, and the outgoing transitions the
caller's role can take, each with a status of `ready`, `needs_input` or `blocked`, its unsatisfied requirements and its
reason codes (Decision 3 says which steps a caller sees). It is additive:
`GET /entities/:id/transitions` and the refusals of `executeTransition` keep their shape. `waitingOn` names roles and the
assignee, never other people. The engine computes it once, for the caller, and the record page, the board, the partner
API and the mobile client render it.

### Decision 2 — reasons are stable codes

The codes are `ROLE_MISSING`, `CREATOR_RULE`, `ASSIGNEE_RULE`, `PRIOR_ACTOR_RULE`, `CONDITION_NOT_MET` (a field
condition, no detail), `SERVICE_NOT_PERMITTED` and `SERVICE_NOT_PERMITTED_TERMINAL`. A refusal carries the same code the
answer gives for that transition, so a segregation rule no longer reads as a condition. `ROLE_MISSING` appears in refusals and on the partner API; the
answer never lists a step for it (Decision 3). The API returns codes, never
sentences (ADR-024); a service caller reads the code as `meta.reason` on the partner API.

### Decision 3 — visibility is the caller's own, and least needed

- The answer is always for the caller. No parameter asks on behalf of another person, and the `roles` query of the
  existing endpoint is not carried over.
- The read gate is the one the transitions list uses (`hasEntityAccess`). A caller who cannot read the record gets 404
  with the same body as a missing record.
- A reason code describes the caller and is never computed for anyone else. A notification therefore carries no reason
  code, only that the recipient has something to do, with a link; the recipient's own answer is computed when they
  open the record.
- A transition whose conditions read a field the caller cannot read always reports `blocked` with `CONDITION_NOT_MET`,
  whatever the field holds, so the status is never a yes/no oracle on that field. `executeTransition` still decides on
  the real value.
- A caller sees a step only if their role can take it: it is `ready`, `needs_input`, or `blocked` by a rule or a
  condition (the creator, assignee and prior-actor rules, a field condition). A step that the caller's role cannot
  take is never listed, whatever else would block it, so its label and its role stay private; it is folded into a
  generic "waiting on someone else". A caller who can take none of the state's steps, such as a customer, therefore
  gets the state, whether it is final and that line only. `waitingOn.roles` is shown only to a caller who can take at
  least one step of the current state; the assignee's name only if the caller could already read it. A requester who
  can take one step (for example "withdraw") so learns the role names the record waits on, but no step labels.
- The answer never contains a condition tree or an operator name, and no role list beyond the roles that can act.

### Decision 4 — one rule for "this required field is filled"

`satisfied(fieldType, value, context)` in `packages/entity-engine` is the only rule, used by the answer and by
`executeTransition`:

- A `file` or `files` field is filled only by a file that belongs to this record, in this tenant, with scan status
  `clean`, or `unscanned` on a stack that skips scanning: exactly what `isServableScanStatus` in `@platform/files`
  accepts, so a file that cannot be opened cannot fill a field. A file that is `pending`, `quarantined`, `scan_failed`
  or `deleted` does not fill it. A `pending` file shows as "waiting for the scan", a requirement that fixes itself, not as a block. A
  comment attachment never fills a field.
- A line-items field is filled only by at least one row. ADR-026 is unchanged.
- Every other field type keeps today's rule.

### Decision 5 — the answer and the execution agree

The answer and `executeTransition` evaluate the same rules in one place. The answer is a snapshot: `executeTransition`
re-evaluates every rule under its lock, so a stale answer can only cause a refusal, never a wrong approval. The one
exception is the unreadable-field case in Decision 3, where the answer withholds a button the engine might still accept.

### Decision 6 — the answer is cheap, and a module needs no code

The number of queries does not grow with the number of transitions, and a test pins that. The answer reads the
workflow definition and field types, so it serves every template with no module code (ADR-004).

## Consequences

- A person at any step sees what is next, who it is waiting on, what they must provide and, for a step their role can
  take but a rule blocks, why. A new workflow needs no screen code to be understandable.
- **A behaviour change in `executeTransition`.** A transition that requires a file field is now refused unless the file
  is a `clean` file of this record, and a required line-items field is refused when empty. Both were accepted before.
  A record whose file field holds anything else is refused until the field is filled again. The first build pull
  request lists the affected seeded workflows and the open records whose required file field holds a file that is not
  `clean`, since those are the ones that will be refused; the two file fields of the vendor-approval module are the
  known case.
- A person sees less than the whole workflow, by design. A step their role cannot take is not listed and a customer
  sees the state and "waiting on someone else" only. A person who held a step's role in the #691 walk-through and met
  a step belonging to another role now sees the generic waiting line, not a disabled button with a label.
- The refusal code changes from one `CONDITION_NOT_MET` to the more exact codes. A client that tests for
  `CONDITION_NOT_MET` on a segregation rule sees a different code; the partner API changes only for a service caller.
- The transitions list stays as it is. It can be retired in a later ADR once no client reads it.

## Risks

- **Authorization disclosure.** The answer reports authorization state. Decision 3 is that surface, so the first build
  pull request is reviewed against it with `/security-review`, including a test that a condition on an unreadable field
  gives one answer for every value.
- **A stack that skips scanning in production.** `unscanned` fills a file field there, so any file does. That is
  today's deployment setting, not a new risk, but it is now visible: the owner decides whether production may skip
  scanning.
- **The behaviour change** in Decision 4 refuses records that used to pass. The first build pull request lists them
  before it ships.

## Alternatives rejected

- **A (leave as it is).** Every new workflow is unexplained, and the next module repeats the walk-through finding.
- **B (fix each client).** Each client carries a copy of the rules, and a copy drifts or leaks.
- **Computing the answer for another person** (a manager's view). It would let a caller learn why someone else is
  blocked; no requirement needs it.
- **Listing every step to everyone, with `ROLE_MISSING` on the ones a role cannot take.** It leaks internal step labels
  and role names to anyone who can take any one step, such as a requester who may withdraw (owner, 2026-12-25).
- **A reason code in a notification.** It would be computed for a recipient who did not ask, which Decision 3 rules out.

## Open questions

- **Q1: where the admin "Override state" control sits once buttons are visible.** Owner: the project owner. Closed in the
  first UI pull request; the spec recommends a secondary menu, unchanged.
- **Q2: retiring `GET /entities/:id/transitions`.** Owner: the project owner. Trigger: no client reads it.
- **Q3: whether production may skip virus scanning.** Answered (owner, 2026-12-25): no. The configuration refuses to
  start in production with scanning skipped (`SKIP_AV_SCAN`, `packages/config/src/env.ts`), so `unscanned` never
  occurs there and never fills a required file field. The same answer settles evidence-on-close Q-8.

## Not covered

- Changing what a transition allows, parallel approval (#65), the workflow canvas, and building the mobile client.
- The wording of email, SMS or WhatsApp messages.
