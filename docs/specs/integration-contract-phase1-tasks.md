# Implementation Plan: integration contract Phase 1 (T3, T4, T5, T6)

**Spec:** [docs/specs/integration-contract.md](integration-contract.md) (T3 #1600, T4 #1601, T5 #1602, T6 #1603; R1, R2, R3, R5, R11, R15, V2, V3, V10)
**ADRs:** ADR-012 (Amendment 1 S2, S5, S8; Amendment 2 C1, C2, C4, C6), ADR-001 Amendment 1 and ADR-019 (RLS, analytics grants), ADR-006 (access), ADR-007 (workflow config RLS)
**Generated:** 2026-12-26
**Status:** PR A built on `feat/PLAT-1600-t3-source-columns` (2026-12-26); PRs B to E not started. The owner signed off the
Phase 1 scope on 2026-12-26, and each PR needs its own `approve-plan`.

**Owner decisions for PR A (2026-12-26, with `approve-plan`):** `closed_at` is kept by a trigger on `entity_instances`
and one on `workflow_states`, so every state write is covered, raw SQL included; a reopening that collides with an
open pair is 409 `SOURCE_REF_OPEN`; existing items in a final step are backfilled with `closed_at = updated_at`; the
seven columns are excluded from analytics.

Phase 1 is five PRs, built in order, each on its own branch. Each carries the isolation tests for what
it adds, so T6 is done when PR E merges. Every PR touches tables, routes or auth, so each gets
`/security-review`, plus `/review` scaled to its diff. Each PR also updates
`docs/third-party-api-design.md` (T17), this file, the contract's §T, a week-log entry and the 3A row.

Phase 2 (T7, T8, T10, T21) is out of scope.

---

## PR A — T3 schema: source columns and `closed_at` (#1600)

**Goal:** every work item can carry a source block, and `closed_at` is right on every state write, so V3
is a database constraint.
**Gate:** db, entity-engine and workflow-engine tests, and the isolation suite, pass.

| task | what                                                                                                                                                                                                                                                                                                                                    | requirement | status |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| T3a  | Migration `0192`: nullable `source_system`, `external_ref`, `source_url`, `source_version`, `source_revision` (bigint), `source_updated_at`, `closed_at` on `entity_instances`; CHECKs for lengths (256, 2048, 128), revision ≥ 1, and all-or-none of the required source columns; Drizzle schema; analytics annotation; down migration | C1, V3      | done   |
| T3b  | `closed_at` kept on every state write: one place sets it from the item's workflow state's `is_terminal` on insert and on every change of `current_state` or `workflow_id` (single, bulk, automation, SLA, override, direct write, child reset, create), and a state's `is_terminal` change cascades to the items in that state          | C1, V3      | done   |
| T3c  | Backfill `closed_at` for items already in a terminal state                                                                                                                                                                                                                                                                              | V3          | done   |
| T3d  | Partial unique index on (`tenant_id`, `workflow_id`, `source_system`, `external_ref`) where `closed_at IS NULL AND deleted_at IS NULL AND source_system IS NOT NULL`, with `lock_timeout` and a `-- Locking:` note (large table)                                                                                                        | R2, V3      | done   |
| T3e  | Isolation tests (real Postgres): RLS covers the new columns; the index refuses a second open pair and allows it in another tenant, workflow or source, after a close, and after a soft delete; `closed_at` is set and cleared on every path above                                                                                       | R15, R2     | done   |

## PR B — T3 create and read path (#1600)

| task | what                                                                                                                                                                                                                                                                                     | requirement | status |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| T3f  | `source` block on `POST /api/v1/tickets` (Zod, §I shapes); `sourceSystem` from the caller's `source_slug`, a different one sent is 422 naming it; partner key with a block, or a service with no slug, 422 `SOURCE_NOT_REGISTERED`; a service create without a block 422 naming `source` | R1          | todo   |
| T3g  | `contractVersion` check, 422 `CONTRACT_VERSION_UNSUPPORTED` naming the supported versions                                                                                                                                                                                                | R11         | todo   |
| T3h  | Duplicate open pair: 409 `SOURCE_REF_OPEN` with the existing id, scoped to the caller's own source, tenant and workflow; idempotent retries unchanged                                                                                                                                    | R2          | todo   |
| T3i  | Read returns the source block on the ticket read and list routes; error codes in the error handler; isolation tests for the routes. Decide and test which roles (customer, agent, partner) may read `external_ref` and `source_url`, rather than inheriting PR A's search select         | R1, R15     | todo   |

`summary` is accepted on create only once PR D lands; until then a create that sends one is 422.

## PR C — T3 slug and access (#1600)

| task | what                                                                                                                                                           | requirement | status |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| T3j  | Set `source_slug` on an existing registered service (409 `SOURCE_SLUG_TAKEN`); release a slug only when none of the service's work items is open; both audited | D3, R2      | todo   |
| T3k  | The D3 precedence rule as one shared check, used by every third-party route and the service branch of `hasEntityAccess`                                        | D3, R2, V9  | todo   |
| T3l  | `actor_is_creator` / `actor_not_creator` for a service actor resolve by slug                                                                                   | D3, R2      | todo   |
| T3m  | 403 `SOURCE_TRANSFERRED_READ_ONLY` on a transition of an item that closed before the transfer; isolation and route tests for every R2 transfer criterion       | D3, R2, R15 | todo   |

## PR D — T4 copied fields (#1601)

| task | what                                                                                                                                                      | requirement | status |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| T4a  | The declared copied-field list on a workflow (configuration, seed SQL or admin UI); `summary` on create checked against it, 4000 a value and 16 KB in all | R3          | todo   |
| T4b  | Copied fields read-only: user, internal API and automation writes refused, field unchanged                                                                | R3, V2      | todo   |
| T4c  | `pii` / `financial` copied fields redacted on every third-party read; isolation tests                                                                     | R3, R15     | todo   |

## PR E — T5 source updates (#1602), closes T6 (#1603)

| task | what                                                                                                                                                                                          | requirement | status |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------ |
| T5a  | `PUT /api/v1/tickets/{id}/source` and `POST /api/v1/workflows/{workflowId}/source-updates` (by key: open, else most recently closed, else 404); `transition` verb required                    | R5          | todo   |
| T5b  | Revision ordering: `applied`, `older_revision`, `same_revision`, 409 `SOURCE_REVISION_CONFLICT`; timeline entry attributed to the service; 403 `SOURCE_TRANSFERRED_READ_ONLY` and by-key skip | R5, D3      | todo   |
| T5c  | Every not-applied update and every 409 counted (a per-connection counter the R14 health screen will read); admin revision reset, audited                                                      | R5, V10     | todo   |
| T5d  | Isolation tests for every new row and route; T6 closed                                                                                                                                        | R15         | todo   |
