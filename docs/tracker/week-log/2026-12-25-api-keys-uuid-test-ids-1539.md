# 2026-12-25 — api-keys tests: UUID path ids after #1524 and #1539 crossed

## Done

- `main` CI went red at `598c43bb`. #1524 added two service-key tests (`rotate.test.ts`,
  `emergency-rotate.test.ts`) that call the routes with non-UUID path ids. #1539 then made those routes
  validate `:id`, so the requests got a 400 before the 422 `SERVICE_VERB_NOT_YET_AVAILABLE` the tests
  expect. Each PR was green on its own.
- The two tests now use `10000000-0000-4000-8000-000000000008` and `…0009`, the same placeholder
  pattern as the rest of the api-keys tests. No route code changed.

## Verification

- api-keys route tests pass locally; api typecheck, eslint and prettier pass.
