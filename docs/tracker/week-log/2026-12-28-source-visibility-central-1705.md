# 2026-12-28 — integration contract follow-ups from the #1705 review (G-1, G-2)

Branch: `fix/PLAT-1705-source-visibility-central`, cut from `feat/PLAT-1600-contract-phase1` (PR #1705). Track 3A.

## Done

- **G-1, source fields on internal routes.** A sweep of every internal route that calls an entity-engine function returning a
  work item found three that did not call `applyInternalSourceVisibility`. Only `entities/create.ts` leaked: `createEntity`
  returns the source block, so agents received `externalRef` and `sourceUrl`. `entities/create-child.ts` and
  `entities/list-children.ts` use the mapper in `child-relations.ts`, which carries neither field, so stripping there is a
  precaution against a later mapper change. The new `apps/api/src/lib/source-visibility.architecture.test.ts` fails when an
  internal route file calls one of those functions without the helper, unless the route is listed with the reason it returns no
  work item. Limits (#1753 review): it checks each file rather than each handler, and it does not see routes that read
  `entity_instances` directly. Third-party routes are out of its scope; they format the source block for the owning service
  themselves.
- **G-2, the unlocked closed-item check.** `apps/api/src/routes/api-keys/slug-claim-cutoff.ts` (`lockSlugItemsForClaim`) locks
  the slug's work items `FOR SHARE` and stamps the cutoff with `clock_timestamp()` after the locks. Inline registration, `PATCH`
  and `transfer-slug` all use it. It runs before any `registered_services` lock: source updates lock a work item and then the
  service row, so the opposite order could deadlock a transfer. A close that waits on the lock can end up read-only to the new
  holder, the fail-closed side.

## Tests

- Agent and admin cases for the three routes (`create.test.ts`, `children.test.ts`). They fail without the route fix, because
  the mocks return source fields for the child routes too.
- `tests/isolation/inline-service-slug-cutoff.isolation.test.ts`: a close holds its row lock while an inline claim runs. The
  claim waits, stamps a cutoff at or after `closed_at`, and the new service gets `403 SOURCE_TRANSFERRED_READ_ONLY`. It fails
  on the old `create.ts`.

## Second review round (#1753, head `8353565c`)

- **G-1:** the guard's hand-kept function list missed `bulkUpdateEntities` and `setEntityInstanceSeverity`, so it never selected
  `bulk-update.ts` or `update-severity.ts`. The list is now derived from the engine's types: the test uses the TypeScript checker to
  find every function `@platform/entity-engine` exports whose awaited result carries an `EntityInstance`. That also found
  `bulkCreateEntities`, and `entities/bulk-create.ts` returned the created items to agents without stripping. It now strips them,
  with agent and admin tests.
- **G-2:** `lockSlugItemsForClaim` locked every work item of the slug and loaded every `closed_at`. It now locks only open items
  (`closed_at IS NULL`, counted in the database) and checks for closed items with a single-row query after the lock. A new isolation
  test shows a closed item stays unlocked during a claim while an open one is locked; it fails on the old helper.
- **S-1 (suggestion), not done:** a response-level test check for source fields reaching non-admins.
