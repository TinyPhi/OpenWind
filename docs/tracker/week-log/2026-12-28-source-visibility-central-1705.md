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
