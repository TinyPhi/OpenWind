## 2026-12-24 — Solution packs: rules the tenant removed, rules a version drops, and an admin owner

**Session type:** Code
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1498-upgrade-rules`

Closes #1498, a follow-up from the review of #1490 (ADR-022 Amendment 2, Decisions 3 and 4). The owner chose the
behaviour for items 1 and 2 on 2026-12-24: skip and report, and report and keep managed.

### Done

- **Archived or deleted managed rules (`apply-config.ts`):** a schedule rule or automation rule whose hash the previous
  apply recorded, but which is no longer live, is reported in `skippedRows` ("archived or deleted by the tenant since
  the previous pack apply") and not recreated. Its previous hash is carried forward. Unlike a refused edit, this does
  not roll back the upgrade. Schedule rules are archived (`deleted_at`); automation rules have no archive and are
  deleted outright, so both cases are covered.
- **Rules a later version drops (`trackOrphanedRows`):** every managed key in the previous `row_hashes` that the new
  version does not declare is reported in `orphanedRows`. The row is left unchanged and its hash carried forward, so a
  later version can declare it again (for example to switch it off).
- **`--owner` admin role (`apply.ts`):** besides tenant membership, the owner must hold the `admin` project role in the
  tenant's Zitadel organisation (`readUserRoles`). No organisation, an incomplete role list, or no `admin` role refuses
  the apply, in dry run as well. The check runs in `applyPack`, so a future route gets it too. It runs outside the
  precheck transaction, because it calls Zitadel.
- `skippedRows` and `orphanedRows` are in the result, the CLI output and the tenant audit entry's metadata.
- Unit tests in `solution-apply.test.ts` for each case.

### Good to know

- Any test that applies a solution pack to a real database now needs `readUserRoles` mocked. The dry-run isolation test
  from #1497 and the lifecycle test planned for #1500 apply one, so whichever lands after this one adds the mock.
