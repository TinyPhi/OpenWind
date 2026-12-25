## 2026-12-25 — two service-key rotate tests used non-uuid ids and turned main red

**Session type:** Fix (main CI)
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1538-api-keys-test-ids`

CI on `main` failed at the merge of #1539 (run 51655308167): one test file in each of two shards, both with
`expected 400 to be 422`.

### What happened

#1539 validates `:id` as a uuid on the four api-keys id routes, so a request with `key-1` now gets 400 before it
reaches the handler. It changed the placeholder ids in the tests that existed on its branch. Two tests came from
#1524 (commit `8dac75c2`, merged earlier the same night): refusing a rotate and an emergency rotate of a service key
that holds `entity:ticket:transition` (#1508). They used `svc-key-transition` and `target-svc-transition`, expect 422,
and now get 400. #1539's branch was cut before #1524 and did not contain them, and its note already said #1524 edits
the same two route files, so this is the merge that note warned about.

### Done

- `rotate.test.ts` and `emergency-rotate.test.ts`: those two tests use a fixed uuid, as every other test in the files
  does. No assertion, route or schema changes. The api-keys route folder passes: 166 of 166 (it was 164 of 166).

### Good to know

- Two PRs that each pass alone can break `main` together when one adds a test with an input the other starts to
  reject. A run on `main` after the second merge is what shows it.
