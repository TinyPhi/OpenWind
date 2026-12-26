# Next Steps

> For one record and one person, the workflow engine answers: what must happen next, who can do it, and what is
> stopping me. Every client shows that one answer.

status: approved
created: 2026-12-25
updated: 2026-12-26

Tracking issue: #1582 (claims ADR-033). Found in the #691 walk-through on 2026-12-25. Builds on
[segregation-of-duties](segregation-of-duties.md), [integration-contract](integration-contract.md) and
[workflow-ownership-admin](workflow-ownership-admin.md); closes #1580 in phase 3.

---

## §G Goal

A person who opens a record sees, without reading a manual or trying things: where the record is, who it is waiting on,
what they can do now, what they must provide first, and, for anything they cannot do, why. The engine computes this
once. The record page, the board, notifications, the partner API and the mobile client show the same answer, so a
new workflow or module needs no screen code to be understandable.

## §C Constraints

| constraint   | value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| stack        | `packages/workflow-engine` computes it; one Hono route in `apps/api`; one next-step component and one requirement dialog in `apps/admin-ui`, the only UI that serves agents, admins and customers. TypeScript, Zod schemas, no `any`.                                                                                                                                                                                                                                                                                                                                    |
| contract     | Additive. `GET /entities/:id/transitions` and `executeTransition` keep their behaviour and shape. A new endpoint and new fields only (ADR-033, amending ADR-006).                                                                                                                                                                                                                                                                                                                                                                                                        |
| auth         | `requireAuth()`. Same read gate as the transitions list (`hasEntityAccess`): a person who cannot read the record gets 404, not 403.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| visibility   | The answer is always for the caller: no parameter asks on behalf of another person, and the `roles` override of the existing endpoint is not carried over. A caller sees a step only if their role can take it; a step their role cannot take is never listed and counts toward "waiting on someone else" (ADR-033 Decision 3). A reader who can act sees who it is waiting on and what is missing. The reasons a transition is blocked are the caller's own and never describe another person. No condition tree, rule text or role list beyond the roles that can act. |
| rate limit   | The default per-tenant limiter applies (ADR-013); no new limit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| modules      | No module-specific code (ADR-004). It reads the workflow definition and field types, so it serves every template (ADR-031 Decision 2).                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| i18n         | Every string in the UI is a translation key (ADR-024). The API returns codes, never sentences.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| out of scope | Changing what a transition allows; parallel approval (#65); the workflow canvas; admin "Override state"; building the mobile client (it receives the contract only); wording of email, SMS or WhatsApp messages.                                                                                                                                                                                                                                                                                                                                                         |

## §I Interfaces

`GET /entities/:id/next-steps` returns `{ data }`:

```
state:     { name, label, isFinal }
waitingOn: { roles: string[], anyone: boolean, assignee: { userId, displayName } | null } | null   (null when final;
            roles only for a caller who can take at least one step of this state)
steps: [
  { transitionId, label, toState,
    status: "ready" | "needs_input" | "blocked",
    requirements: [ { kind: "field" | "comment", name?, label?, fieldType?, satisfied } ],
    blockedBy: [ { code } ] } ]
```

- `ready`: the person may take it now. `needs_input`: they may take it, but a requirement is unsatisfied. `blocked`:
  they may not, and `blockedBy` says why. A step the caller's role cannot take is not in `steps` at all.
- Reason codes (stable, also used in refusals and in the partner API as `meta.reason`): `ROLE_MISSING` (refusals and the partner API only; the answer never lists such a step),
  `CREATOR_RULE`, `ASSIGNEE_RULE`, `PRIOR_ACTOR_RULE`, `CONDITION_NOT_MET` (a field condition, no detail),
  `SERVICE_NOT_PERMITTED`, `SERVICE_NOT_PERMITTED_TERMINAL`. A reason code always describes the caller (for
  example `CREATOR_RULE` means the caller created the record); the answer cannot be computed for anyone else. A
  transition whose conditions read a field the caller cannot read always reports `blocked` with `CONDITION_NOT_MET`,
  whatever that field holds (V7).
- `satisfied(fieldType, value, context)` lives in `packages/entity-engine`. It is the only rule for "this required
  field is filled", used by both this answer and `executeTransition`.

## §R Requirements

R1: every outgoing transition of the current state that the caller's role can take is described for the caller as `ready`, `needs_input` or `blocked`.
✓ A record at a state with three transitions, all open to the caller's role, returns three steps. A transition the caller's role cannot take is not listed; it counts toward `waitingOn` (R3), so its label stays private; its role is named only in `waitingOn`, and only to a caller who can take a step (ADR-033 Decision 3: a requester who may withdraw learns the roles the record waits on, not the step labels).
✓ A transition with an unfilled required field is `needs_input`, with that field listed unsatisfied, not `blocked`.
✓ A transition whose conditions read a field the caller cannot read is `blocked` with `CONDITION_NOT_MET` whether the condition holds or not; changing that field's value never changes the answer.

R2: reasons are typed and the same everywhere.
✓ Each refusal in `executeTransition` carries the same code the next-steps answer gives for that transition. `CONDITION_NOT_MET` no longer hides which segregation rule failed.
✓ The partner API returns the code as `meta.reason` for a service caller; a person or partner keeps today's response.

R3: the answer says who the record is waiting on.
✓ `waitingOn.roles` is the union of roles on the state's outgoing transitions, and `assignee` is the record's assignee. A final state returns `null`.
✓ A transition with no role restriction sets `anyone` to true, and `roles` lists only the restricted ones, so the union is never silently empty.
✓ `waitingOn.roles` and the assignee's name are returned only to a caller who can take at least one step of the state (and, for the name, could already read it). Any other caller, a customer for example, gets the state, whether it is final and a generic "waiting on someone else" line, with no step and no role name.

R4: visibility is least-needed.
✓ A caller who cannot read the record gets 404 with the same body as a missing record.
✓ The response never contains a condition tree or a rule's operator name.
✓ No request parameter computes the answer for another person, so a caller cannot learn why someone else is blocked.
✓ A caller whose role takes none of the state's steps receives no step list and no role name.

R5: "required field is filled" depends on the field type.
✓ A `file` or `files` field is filled only by a file that belongs to this record and is `clean`, or `unscanned` where scanning is off (ADR-033 Decision 4). A comment attachment does not fill it.
✓ A file that is `pending` shows as "waiting for the scan", not as blocked; a `quarantined` or `scan_failed` file does not fill the field.
✓ A required line-items field is filled only by at least one row.
✓ Other field types keep today's rule (null, undefined or empty string is missing); no behaviour change for them.

R6: the answer and the execution never disagree.
✓ Over a table of workflows and actors, `ready` and `needs_input` transitions are accepted by `executeTransition` once the requirements are met, and every listed `blocked` one is refused with the same code (a transition the caller's role cannot take is not listed, so a separate test calls `executeTransition` for it and expects `ROLE_MISSING`), except a transition blocked only because it reads a field the caller cannot read (V7): the answer withholds the button and `executeTransition` still decides on the real value.

R7: the record page shows the answer as actions, not a menu.
✓ Ready actions are visible buttons next to the state. A `needs_input` button says what it needs. A blocked action is shown disabled with its reason as text.
✓ Choosing a `needs_input` action opens a dialog that asks for each missing requirement with that field's own editor (a file picker for a file field) and the comment, and completes the transition on one confirm.

R8: the page is never blank.
✓ Loading shows a placeholder. A failed request shows "couldn't load actions" with a retry. An empty answer says who the record is waiting on (the roles only for a caller who can take a step, otherwise "someone else"), or that it is complete.

R9: the history says what happened.
✓ Attaching, viewing and downloading a file are three typed events with three lines; an upload by a person never reads as a download, and an upload writes an attached line whether or not a scan runs. The viewed-versus-downloaded half shipped in #1587 (part of #1580); this requirement adopts it.

R10: other clients read the same answer.
✓ The board card shows a "needs <field>" or "waiting on <role>" badge from it (the role only for a caller who can take a step, otherwise "waiting on someone else"); a notification about a record says only that the recipient has something to do, with a link, and never carries a reason code (V8); the integration contract documents the endpoint for the mobile client.

R11: the answer is cheap.
✓ A test shows the number of queries does not grow with the number of transitions.
✓ Latency is a recorded note, not a gate: the T4 PR states the p95 of this endpoint against `GET /entities/:id/transitions` on one fixed record (five transitions, 200 sequential requests, local stack).

R12: a stale answer is handled.
✓ When `executeTransition` refuses a step the page offered (the record moved or the rules changed), the page refetches, shows the current answer and says what changed; it never goes blank.

## §V Invariants

- V1: the next-steps answer and `executeTransition` evaluate the same rules in one place; neither has its own copy.
- V2: nothing in the answer lets a caller learn a record, a rule or a person they could not read already.
- V3: a required file field is never satisfied by a file from another record, another tenant, or one that is `pending`, `quarantined` or `scan_failed`.
- V4: the existing transitions endpoint and the engine's refusals keep their current shape.
- V5: no module-specific code anywhere in this feature.
- V6: the answer is a snapshot; `executeTransition` re-evaluates every rule under its lock, so a stale answer can only cause a refusal, never a wrong approval.
- V7: a transition whose conditions read a field the caller cannot read has one fixed answer (`blocked`, `CONDITION_NOT_MET`) whatever the field holds, so the answer is never a yes/no oracle on that field.
- V8: a notification never carries a reason code or any other per-person blocked state; a person's own answer is computed only when they ask for it.
- V9: a step the caller's role cannot take is never listed, so no step label reaches a caller who cannot take it, and no role name reaches a caller who can take no step (ADR-033 Decision 3).

## §T Tasks

| id  | task                                                                                                                                                                                                                           | phase | status | depends |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ------ | ------- |
| T0  | ADR-033, written by the owner (amends ADR-006): the answer, the reason codes, the visibility rule                                                                                                                              | 0     | todo   | —       |
| T1  | Reason codes as a type; the condition evaluator returns the failing rule's code and the fields a condition reads (V7), not a bare false                                                                                        | 1     | todo   | T0      |
| T2  | `satisfied(fieldType, value, context)` in `packages/entity-engine`, with the file rule; `executeTransition` uses it                                                                                                            | 1     | todo   | T0      |
| T3  | `getNextSteps` in `packages/workflow-engine`; no query per transition                                                                                                                                                          | 1     | todo   | T1,T2   |
| T4  | Route, Zod schema, tests: reader and non-reader, cross-tenant 404, no on-behalf-of, agreement table (R6), unreadable condition field (V7), query count (R11)                                                                   | 1     | todo   | T3      |
| T5  | `/security-review` of T1 to T4 (it discloses authorization state)                                                                                                                                                              | 1     | todo   | T4      |
| T6  | Refusals carry the codes; partner API returns `meta.reason` for a service caller (with #1505, built once, as asked in #1567 G-2)                                                                                               | 1     | todo   | T1      |
| T7  | Next-step component in `apps/admin-ui`; record page shows buttons, reasons and the three states (R7, R8)                                                                                                                       | 2     | todo   | T4      |
| T8  | Requirement dialog uses `FieldInput` for each missing field, including the existing file picker, and the comment                                                                                                               | 2     | todo   | T7      |
| T9  | Translation keys for the component and the reasons (ADR-024); phone width and keyboard checks                                                                                                                                  | 2     | todo   | T7      |
| T10 | History lines for the typed file events attached, viewed, downloaded from one vocabulary (R9); `file_viewed` shipped in #1587, so only the unification is left                                                                 | 3     | todo   | T4      |
| T11 | Board badge, a generic notification with a link and no reason code (R10, V8), integration-contract section for the mobile client                                                                                               | 3     | todo   | T4      |
| T12 | Scripted walk-through of vendor approval per role (the #691 steps) as the acceptance check                                                                                                                                     | 4     | todo   | T8,T10  |
| T13 | Page handles a refused step by refetching and saying what changed (R12); documents the endpoint in the integration contract and `docs/third-party-api-design.md`                                                               | 2     | todo   | T7      |
| O1  | Closed 2026-12-25 (ADR-033 Decision 4): only `clean`, or `unscanned` where scanning is off; `pending` shows "waiting for the scan"                                                                                             | —     | closed | T0      |
| O2  | Closed 2026-12-25 (ADR-033 Decision 4): yes, at least one row; ADR-026 is unchanged                                                                                                                                            | —     | closed | T0      |
| O3  | Closed 2026-12-25 (ADR-033 Decision 1): `waitingOn` names roles and the assignee only, never other people                                                                                                                      | —     | closed | T0      |
| O4  | Open: where the admin "Override state" control sits once buttons are visible. Recommended: a secondary menu, unchanged                                                                                                         | —     | open   | T7      |
| O5  | Closed 2026-12-25 (ADR-033 Decision 3): a caller who can take no step gets no step list and no role names, only the state and "waiting on someone else"; one who can take a step sees only the steps their role can take (G-3) | —     | closed | T0      |

phase gate: all unit and integration tests pass before the next phase starts. Phase 1 is deployable alone: nothing calls the new endpoint yet.

## §B Bugs / Backprop Log

| id  | what failed                                                                    | root cause                                                                                                                          | promoted to §V? |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| B1  | A person who cannot take a transition sees nothing and learns no reason (#691) | `getAvailableTransitions` filters by role and conditions and returns no reason; a failed rule is refused as `CONDITION_NOT_MET`     | V1              |
| B2  | A required file field was never filled by the person's upload                  | the engine checks a required field by presence of any value; the dialog collects every required field as text                       | V3              |
| B3  | A failed actions request showed an empty page                                  | the record page has no error state for the transitions request                                                                      | R8              |
| B4  | An upload showed as two "downloaded" lines and no attached line (#1580)        | the download route logs every file fetch, including the preview fetches after an upload, and the attach step waits for a clean scan | R9              |

---

_spec is source of truth — update as decisions are made_
