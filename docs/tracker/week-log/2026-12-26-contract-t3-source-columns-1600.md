# 2026-12-26 — integration contract T3, PR A: source columns and `closed_at`

**Track:** 3A (integration layer).
**Issue:** #1600 (integration contract T3; C1, R2, V3). Plan: [integration-contract-phase1-tasks](../../specs/integration-contract-phase1-tasks.md).

## Done

- The owner signed off Phase 1 (T3 to T6) and approved the five-PR split and PR A's plan, with four decisions the spec
  left open (recorded in the plan).
- Migration `0192` adds `source_system`, `external_ref`, `source_url`, `source_version`, `source_revision`,
  `source_updated_at` and `closed_at` to `entity_instances`. A CHECK keeps the required source fields together and
  enforces the §I caps (256, 2048 and https, 128, revision ≥ 1).
- `closed_at` is owned by a trigger: set when the state is a final step of the item's workflow, cleared otherwise, on
  insert and on every write of `current_state`, `workflow_id` or `closed_at`. A second trigger follows a step's
  `is_terminal` change. Existing items in a final step are backfilled with `closed_at = updated_at`.
- A partial unique index allows one open, not deleted, work item per (tenant, workflow, `source_system`,
  `external_ref`). A reopening transition or step edit that collides returns `409 SOURCE_REF_OPEN`, typed in the
  workflow engine and mapped in all three API error handlers.
- Review fix (abmish, #1656): a third trigger recomputes `closed_at` when a step row is inserted under a name items
  carry, as the canvas save and module seeds do when they delete and re-add a step. Deleting a step leaves its items'
  `closed_at` unchanged, because reopening them there would make a delete-and-re-add-as-final save collide on the
  unique index, which cannot be deferred.
- Principal review (#1656): isolation tests for a bulk state move and a restore that would reopen a pair (both refused
  whole, nothing changed); the bulk route's all-or-nothing 409 and the approximate backfilled `closed_at` are stated in
  T17; the Locking note counts the 0121 reporting trigger the backfill runs per row; PR B's T3i now decides which roles
  read `external_ref` and `source_url`.
- Tests: isolation test `source-block-closed-at.isolation.test.ts` (every state path, the index, RLS, the CHECK);
  unit tests for the engine error and the three handlers.

## Not done

- The vitest isolation test runs in CI: local database credentials are not available to the agent on this machine. The
  trigger, index, CHECK, backfill and RLS behaviour were checked by hand in a scratch database (`platform_t3b`) built
  from every migration with `psql`, as `app_user` under RLS: 21 checks plus the backfill passed.
- No route reads or writes the source block yet. That is PR B.
- A reopen collision does not name the other open item: the index refuses the write before its id can be read. The
  create path in PR B returns the existing id, as R2 asks.
