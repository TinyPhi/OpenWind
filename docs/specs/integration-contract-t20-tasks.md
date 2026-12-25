# Implementation Plan: T20, `servicePermitted` on workflow transitions

**Spec:** [docs/specs/integration-contract.md](integration-contract.md) (T20; R17, V6, D9)
**ADRs:** ADR-012 (Amendment 1, service keys), ADR-007 (RLS on workflow config tables), ADR-002 (workflow engine)
**Generated:** 2026-12-25
**Status:** implemented on `feat/PLAT-1505-t20-service-permitted` (2026-12-25); the isolation test runs in CI.

T20 is the one contract task that does not wait on T1: its only dependency is #1473, whose three PRs
have merged. It lifts the service-key `transition` gate that #1524 put in. It touches auth, a route, a
migration and the workflow engine, so it gets `/security-review`.

Out of scope here: the R17 criterion about what happens **when transition-outcomes lands** (listing
flagged transitions per tenant, clearing the flag on a deciding transition). It belongs with that spec's
build. Until then no transition declares an outcome, so "deciding" is read as "into a terminal state" (§G).

---

## Phase 1 — Column and engine guard

**Goal:** every transition carries `service_permitted` (false by default), and the engine refuses a
service actor on any transition without it.
**Gate:** workflow-engine unit tests and the migration tests pass.

| task | what                                                                                                                                                                                                                                                                                                                                                      | requirement | status |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| T20a | Migration `0191` (renumbered after #1555's `0190`): `ALTER TABLE workflow_transitions ADD COLUMN service_permitted boolean NOT NULL DEFAULT false` (a constant default, so no table rewrite), down migration in a comment. Drizzle `servicePermitted` on `workflowTransitions`; `WorkflowTransition` type and the engine's transition read model carry it | R17 ✓1      | done   |
| T20b | Engine guard in `executeTransition`, next to the allowed-roles guard: an actor id starting `service:` on a transition whose flag is false throws `TRANSITION_FORBIDDEN` before any write. Checked on the actor id, not on a flag the caller passes, so a caller that forgets cannot fail open. A person is never affected                                 | R17 ✓2, ✓5  | done   |

---

## Phase 2 — Save checks, audit and lifting the gate

**Goal:** no save path can flag a transition into a terminal state; setting the flag is audited; a
service key can hold and use `transition`.
**Gate:** API route tests and the isolation suite pass, plus Phase 1.

| task | what                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | requirement | status |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| T20c | One shared check in `@platform/workflow-engine` (`assertServicePermittedValid`) used by every save path: transition create, transition update (flag or `toState` changing), state update (`isTerminal` turning true with a flagged transition coming in), and the canvas save (states and transitions in one payload). It returns 422 `SERVICE_PERMITTED_TERMINAL` naming each offending transition. `servicePermitted` is an optional boolean in the create, update and canvas Zod schemas | R17 ✓3, ✓4  | done   |
| T20d | Audit: `servicePermitted` goes into the transition snapshot in `apps/api/src/lib/audit-definition-edits.ts`, so a change to it shows in the workflow's audit history like `requiresComment` does                                                                                                                                                                                                                                                                                            | R17 ✓6      | done   |
| T20e | Lift the gate: remove the 422 `SERVICE_VERB_NOT_YET_AVAILABLE` in `api-keys/create.ts`, `rotate.ts` and `emergency-rotate.ts`, and the blanket 403 for `isService` in `third-party/transitions.ts` (the engine guard from T20b replaces it). The existing gate tests are turned around: a service key with `transition` mints, and a service caller is refused only on an unflagged transition                                                                                              | R17 ✓7, D9  | done   |
| T20f | Isolation test (real Postgres): tenant B's service key cannot transition tenant A's work item on a flagged transition (404), and the new column is readable and writable by `app_user` under RLS                                                                                                                                                                                                                                                                                            | R15         | done   |
| T20i | Pack lint: `FORBIDDEN_SQL` in `apps/worker/src/demo-pack/lint.ts` refuses `service_permitted` (whole file, comments included, as the lint already works), so a solution or demo pack can never set the flag and it is only ever set through the audited API. Unit test for a refused pack and for a pack with no mention of it                                                                                                                                                              | R17 ✓6, D9  | done   |

---

## Phase 3 — Admin toggle and docs

**Goal:** an admin can see and set the flag; the docs say the gate is gone.
**Gate:** admin-ui tests and the locale completeness test pass, plus Phases 1 and 2.

| task | what                                                                                                                                                                                                                                                                                                              | requirement | status |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| T20g | Admin UI: a "Services may make this transition" switch in the transition add and edit dialogs of `pages/workflows/detail.tsx` (not `transition-modal.tsx`, which runs a transition), off by default and disabled when the target state is terminal, with the 422 shown inline. New strings in all 11 locale files | R17         | done   |
| T20h | Docs: `docs/third-party-api-design.md` and `docs/runbooks/service-api-keys.md` drop the "until contract T20" gate text and describe the flag; T20 marked done in the contract's §T; changelog fragment; week-log entry; the 3A row in `roadmap-tracker.md`                                                        | T17         | done   |

---

## Owner decisions (2026-12-25)

1. **Seed and solution-pack SQL: a lint rule, not a trigger.** Packs write `workflow_transitions` with SQL (`apps/worker/src/demo-pack/apply.ts`), outside the API's save check. The pack SQL lint refuses `service_permitted` (T20i), so the flag is only ever set through the audited API. A database trigger on terminal states was the alternative; it is heavier and would have to change once transition-outcomes lands. Module seed SQL under `modules/` is reviewed like code and relies on the column default.
2. **The admin toggle ships in this PR (T20g).**

---

## Kick-Off Prompt

```
Read docs/specs/integration-contract.md (D9, R17, V6, T20) and docs/specs/integration-contract-t20-tasks.md.

Implement Phase 1 tasks only (T20a, T20b).

Rules:

- Do not begin Phase 2 until all Phase 1 tests pass
- After each task, run relevant tests and confirm pass before continuing
- If you hit a decision not covered by the spec, stop and ask — do not assume
- If a test fails, run: /spec amend §B to log it before fixing
- If the same bug class could recur, run: /spec amend §V to make it an invariant
```
