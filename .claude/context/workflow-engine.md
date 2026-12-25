# Workflow Engine — Context Guide

Load this when working in `packages/workflow-engine/`, touching transitions, SLA timers,
workflow definitions, or the immutable event log.

---

## What it does

Finite state machine executor. Workflow definitions (states + transitions + guards) are
database rows. The engine enforces guards (role check, condition tree, required fields),
acquires a pessimistic lock, writes the state change + immutable event log + outbox event
atomically, and schedules/cancels SLA timers via the outbox.

---

## Key functions

| Function                    | Purpose                                                                          |
| --------------------------- | -------------------------------------------------------------------------------- |
| `executeTransition()`       | Apply state change — lock, guards, atomic write, outbox                          |
| `getAvailableTransitions()` | List valid transitions from current state (filters by role + condition silently) |
| `getWorkflowEventLog()`     | Read the immutable append-only transition log for an instance                    |
| `evaluateConditionTree()`   | Evaluate an and/or/not/field-comparison tree against entity fields               |
| `createWorkflow()` / CRUD   | Manage workflow definitions, states, transitions                                 |

---

## Invariants that will surprise you

**Pessimistic lock with `FOR UPDATE NOWAIT`.** `executeTransition()` acquires an exclusive row
lock on the entity instance. If another transaction holds it, Postgres throws `55P03`
immediately — the engine re-throws as `TRANSITION_LOCKED`. Callers must retry with
backoff. This prevents TOCTOU races between reading `currentState` and writing the update.

**A field edit takes the same lock.** Every write of a record's `fields` (`updateEntity`, bulk
update, a line-items table write) locks the row, so a transition that starts while one is open
fails at once with `TRANSITION_LOCKED`, and the edit still commits (pinned by
`apps/api/tests/isolation/line-items-engine.isolation.test.ts`). Callers, checked 2026-12-10:

- **API (agent UI and partner API):** `409` with `Retry-After: 5` (the partner API does not cache
  it). The admin UI shows the message, which says to retry; it does not retry by itself.
- **Automation `transition` actions: retried in the action (#1347).** `executor.ts` catches an
  action's error per rule and returns normally, so BullMQ never retries a failed rule (its 3
  attempts cover only errors outside a rule). The transition action therefore retries a
  `TRANSITION_LOCKED` itself, 3 times at 0.2, 0.4 and 0.8 s, each try in its own savepoint (the failed
  `NOWAIT` lock aborts the surrounding transaction, so a plain retry would never work). If the lock
  is still held the run is recorded as `failed`, and the circuit breaker does not count it. The
  pauses keep the rule's transaction open for up to 1.4 s.
- **SLA breacher:** never transitions and takes no `NOWAIT` lock.
- **Seed and demo-pack code:** one step at a time, so it never overlaps itself.

**Transitions are irreversible by design.** There is no undo. A reverse transition must be
explicitly defined in the workflow config. See ADR-002 (WE-02).

**`workflow_events` is append-only.** Rows are never updated or deleted. It is an immutable
audit log. Do not add UPDATE or DELETE paths to this table.

**Segregation-of-duties rules live in `conditions`.** `actor_not_creator`, `actor_is_creator`,
`actor_is_assignee` and `actor_not_prior_actor` (optional `states`) are transition-only operators (`TransitionConditionTree`)
evaluated against an actor context that `executeTransition` loads inside the row lock. They fail closed:
an unidentified actor, an API-key (`apikey:`) or `system` identity satisfies none, and an actor rule under
`not` is never satisfied. "Acted" is a real state change (`from_state <> to_state`), never caller-written
`metadata`. `getAvailableTransitions` takes the actor id so the list matches the guard. Automation rules
cannot use them. Changes to a transition's conditions are audited. See `docs/specs/segregation-of-duties.md`.

**Definition edits are audited** (ADR-028 Decision 3, #1248): states added, updated and removed, SLA hours, transitions
added and removed, and entity fields added, updated and removed each write an `admin_audit_log` entry in the same
transaction (`apps/api/src/lib/audit-definition-edits.ts`). Any new route or code path that edits a definition must call
the same helpers; the engine packages cannot, because they may not import `audit`.

**State override is the one sanctioned exception to "transitions are irreversible".**
`overrideWorkflowState` needs an admin user (never an API key, `system` or automation), the workflow's
`allow_state_override` switch on (off by default), a reason of 10-1000 characters, a real target step different from
the current one, and a caller who did not create the record. It locks the row and writes through the same
`commitStateChange` as `executeTransition`, so it writes an event (a real state change, so it counts as acting), an
outbox event with `override: true`, and moves the SLA timers. The route writes the admin audit entry in the same
transaction. See `docs/specs/state-override.md`.

**Idempotency via `idempotencyKey`.** If the same key has already been used, the existing
event is returned immediately — no guards re-evaluated, no state written. Safe to retry.

**SLA timers use the outbox.** Entering a state with `slaHours` writes a `workflow.sla_scheduled`
event to `outbox_events`. Leaving that state marks undelivered SLA outbox events as delivered
(cancels them). Both the state write and the SLA cancel/schedule commit in the same transaction.

**Metadata redaction happens at INSERT time.** Fields marked `sensitivity: 'pii'` or
`'financial'` on the entity type are replaced with `[REDACTED]` in `workflow_events.metadata`
before the row is written.

---

## Tables owned / read

Owned: `workflows`, `workflow_states`, `workflow_transitions`, `workflow_events`

Reads: `entity_instances` (current state + fields), `entity_fields` (sensitivity metadata),
`outbox_events` (SLA cancellation)

---

## Errors

`WorkflowError` codes: `INSTANCE_NOT_FOUND`, `TRANSITION_NOT_AVAILABLE`, `TRANSITION_FORBIDDEN`,
`TRANSITION_LOCKED` (409 with `Retry-After: 5` — transient, retry), `CONDITION_NOT_MET`, `REQUIRED_FIELDS_MISSING`,
`SLA_TIMER_FAILED`, `WORKFLOW_NOT_FOUND`, `WORKFLOW_STATE_NOT_FOUND`.

---

## Gotchas

- `TRANSITION_LOCKED` is **transient** — the API returns 409 with a `Retry-After` header (what
  `error-handler.ts` and the partner API do, and their tests pin; an earlier version of this note
  said 423). The lock releases when the competing transaction commits (usually milliseconds).
- `getAvailableTransitions()` silently omits transitions the actor can't take (role mismatch
  or condition false). The client cannot distinguish the two — by design.
- Condition evaluation is **short-circuit**: `and` stops at first false, `or` stops at first true.
- SLA cancellation is inside the transaction. If the transaction rolls back, SLA timers
  remain scheduled — they will fire if the state change is never retried.
