## 2026-12-24 — Solution packs: lifecycle test against a real Postgres

**Session type:** Test
**PR:** the one that carries this file
**Branch:** `test/PLAT-1500-pack-lifecycle`

Closes the test gap in #1500 (ADR-022 Amendment 2): the solution-pack lifecycle had unit tests on a mock
database only.

### Done

- **`apps/worker/tests/isolation/solution-pack-lifecycle.isolation.test.ts`**, five ordered steps on one
  non-sandbox tenant:
  1. v1 applies: config SQL rows, two automation rules, `applied_version` 1, a 64-hex SHA-256 per row that
     matches a hash of the row read back, one entry in each audit log.
  2. The tenant edits Rule A; v2 is refused. Rule B's update, which ran before the refusal, is rolled back with
     everything else; version and hashes are unchanged; `last_error` records `PackApplyError`.
  3. With the edit reverted, v2 applies and its hashes round-trip; re-applying v2 is a no-op.
  4. Two concurrent v3 applies: one applies, the other waits on the advisory lock and finds v3 applied. One
     tenant audit entry.
  5. A tenant turned sandbox is refused and nothing changes.
- The test mocks `readUserRoles` and seeds `zitadel_org_id`, so it keeps passing once #1498's owner role check is
  on `main`.

### Found, not fixed

- **Possible duplicate platform audit entry under concurrency.** The winning apply writes its
  `platform_admin_audit_log` entry after its transaction commits; the waiting apply, released at that commit,
  runs the missing-entry backfill and can write a second one. Not reproduced in five runs; the test does not pin
  the platform count for that step.

### Verification

- The new test passes on three repeated runs, and with the other two pack isolation files (44 tests).
- Worker typecheck and eslint clean.
