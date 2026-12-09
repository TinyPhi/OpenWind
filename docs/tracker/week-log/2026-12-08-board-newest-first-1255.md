# 2026-12-08 — The records board shows the newest records, in pages (#1255)

The board loaded one page (50 records, oldest first) and ignored the cursor, so any workflow with more than 50 records hid its newest records with no sign of it. The owner chose newest first (option B).

## Done

- **`packages/entity-engine`:** `listEntities` takes an optional `order` (`asc` by default, `desc`). A descending page sorts by (created_at truncated to milliseconds, id) descending and the cursor continues with `<`. A descending cursor records its order; an ascending cursor is byte-identical to the ones issued before, so cursors held across the deploy still work. A cursor issued for the other order is ignored, like an invalid one, so pages never mix directions.
- **`apps/api` (`GET /entities`):** accepts `order=asc|desc`; any other value is a 400. Tenant filters, scoping and RLS are untouched.
- **`apps/admin-ui` board:** one loader asks for `order=desc&limit=100` and follows `nextCursor` until the last page or 500 records. Past that the oldest records are the ones left out, and a notice says how many are shown and points to the filters. The user-role path (`/entities/my-tickets`, already newest first) shows the same notice when the API reports `hasMore`. Both fetch sites share the loader. The key `workflowRecords.truncatedNotice` is in all 11 locale files (English text in the ten stubs).

## Tests

- A new real-database isolation file pins the contract: newest first is the exact reverse of oldest first; paging with page sizes 1, 2 and 3 never repeats or skips a row, including three rows created in the same millisecond; the default is unchanged; a cursor for the other order is ignored; an ascending cursor has no order marker; tenants never see each other's rows. Three of its seven cases fail without the engine change.
- Five unit tests for the cursor encoding, three for the route (order passed through, omitted means unset, an invalid order is a 400), six for the board (three pages, the 500 ceiling, exactly 500, both `my-tickets` cases, a failed later page). Five of the six board tests fail without the change; the sixth is the "nothing more, no notice" case.
- 84 isolation tests pass across the six files that call `listEntities` (entity engine, export, third-party list, workflow assignee, severity and tags, and the new one). entity-engine 291 and admin-ui 1309 unit tests pass; the API unit suite passes (1580 of 1584; four schedule-rule tests fail only under the minimum-interval variable my own test environment set, and pass with the default).
- `tsc --noEmit` clean in all three packages; ESLint clean with zero warnings allowed.

## Findings that changed the plan

- The first plan kept the API's oldest-first order and would have cut off the newest records past the ceiling. The owner chose to add the order parameter instead.
- A cursor carries no direction, so a descending request would have misread an ascending cursor. The cursor now records its order.

## Left alone

- A workflow with more than 500 records still shows only the newest 500; the notice says so.
- `/entities/my-tickets` is unchanged: it returns the newest 100 and flags the rest.
- The worker's export code also calls `listEntities`; it omits `order` and keeps oldest first. Its tests were not run here.
