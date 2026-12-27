# 2026-12-26 — Integration Contract Phase 1 (Slices B–E)

Issues: `#1600` (T3), `#1601` (T4), `#1602` (T5), `#1603` (T6), `#1613` (T17).
Branch: `feat/PLAT-1600-contract-phase1` (single branch for Slices B–E after PR A `#1656` / migration `0192` merged).

## Implemented

- **Slice B (T3 create/read, `contractVersion`, `409 SOURCE_REF_OPEN`, Option C visibility):**
  - Added `apps/api/src/routes/third-party/source-block.ts` (shared `SUPPORTED_CONTRACT_VERSIONS`, Zod schema with `https://` + control-char checks, `formatSourceBlock`, `applyInternalSourceVisibility`, `validateSummaryPayload`).
  - Wired source block create/read/list into `tickets.ts`, `list-tickets.ts`, and `entity-engine` (`types.ts`, `engine.ts`).
  - Enforced **Option C** across internal entity routes (`get.ts`, `list.ts`, `search.ts`) and third-party routes: `externalRef` and `sourceUrl` returned only to tenant `admin` and the owning `service:<id>` caller; omitted for `agent`, `customer`, and non-owning partner keys.
- **Slice C (T3 slug set/release, D3 precedence, `403 SOURCE_TRANSFERRED_READ_ONLY`):**
  - Migration `0193_registered_services_slug_transferred_at.sql` + journal entry + Drizzle schema.
  - Added `serviceSourceSlug` and `serviceSlugTransferredAt` to `ActingPersonContext` from the existing auth join in `packages/auth/src/dual-identity.ts`.
  - Updated `registered-services.ts` (`PATCH` sets `sourceSlug` when null, `transfer-slug` stamps `sourceSlugTransferredAt`, new `POST /api-keys/services/:id/release-slug` checks zero open non-deleted items).
  - Added shared `matchesServiceOwner` and fail-closed `isTransferredClosedItem` (`<=`) in `packages/workflow-engine/src/entity-access.ts`, wired across `hasEntityAccess`, `hasEntityCommentAccessFull`, `hasTransitionAccess`, all third-party routes, and `actor_is_creator` / `actor_not_creator` in `condition-evaluator.ts` / `engine.ts`.
- **Slice D (T4 copied fields):**
  - Migration `0194_workflows_copied_fields.sql` + journal entry + Drizzle schema.
  - Validated `copiedFields` in `PATCH /workflows/:id` (admin-only non-`apikey:`, checked against `entity_fields`, audited).
  - Enabled `summary` validation on `POST /api/v1/tickets` (allowlist, 4000-char value cap, 16 KB UTF-8 total cap).
  - Enforced V2 read-only in `updateEntity` (`packages/entity-engine/src/engine.ts`), covering internal API/UI writes and `automation-engine`'s `set_field` action.
- **Slice E (T5 source updates & revision reset, T6 isolation tests):**
  - Migration `0195_source_update_counters.sql` + journal entry + Drizzle schema.
  - Added `PUT /api/v1/tickets/:id/source` and `POST /api/v1/workflows/:workflowId/source-updates` (`externalRef` in body, `entity:ticket:transition` required, `FOR UPDATE`, revision ordering, atomic counters, timeline entry attributed to `service:<id>`).
  - Added `POST /entities/:id/reset-source-revision` (human admin only, audited without raw `externalRef`/`sourceUrl`).
- **Tests:** `source-block.test.ts`, `entity-access-d3.test.ts`, `condition-evaluator-d3.test.ts`, and `tests/isolation/integration-contract-phase1.isolation.test.ts`.
- **Docs:** updated `docs/third-party-api-design.md`, `integration-contract-phase1-tasks.md`, `integration-contract.md` §T, and `changelog.d/2026-12-26-contract-phase1.md`.
