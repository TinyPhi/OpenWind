# 2026-12-08 — Commit-scope doc fix (#1256) and an RLS-only test for entity_relations (#1268)

Two small items from the ADR review of 2026-12-08, batched because both are hygiene with no product change.

## Done

- **`.claude/rules/git-conventions.md` (#1256):** four of its six example commit headers used scopes commitlint rejects (`workflow`, `modules`, `isolation`, `adr`), and #1245 and #1230 each failed CI for a header like that. The examples now use scopes that pass, and the doc states the allowed scope list, that an ADR change is `docs(docs)`, the type list, the lower-case subject, and the 100-character header and 150-character body limits. All six examples were fed to the real commitlint config and pass.
- **`apps/api/tests/isolation/reference-links.isolation.test.ts` (#1268, ADR-021 OQ-10):** a layer-2 block of five tests that run raw SQL with no `WHERE tenant_id`, so only the RLS policy on `entity_relations` can keep another tenant out. A tenant reads none of another tenant's relations, an UPDATE touches none of them, an INSERT for another tenant is refused by WITH CHECK, and a tenant still sees its own relation.

## Tests

- 13 of 13 pass in that file (8 existing, 5 new), against a freshly migrated database.
- With row-level security switched off on a throwaway database, exactly the four RLS-dependent new tests fail; the "still sees its own relation" test keeps passing. RLS was switched back on afterwards.
- `tsc --noEmit` and ESLint on the touched test file are clean.

## Left alone

- ADR-021 OQ-10 already points at #1268 in the ADR; this PR closes that issue, and no ADR text changes.
- The commit-message check only validates commits in a PR, so a header that passes locally can still be reworded by a squash title; the doc says to check the header before the first push.
