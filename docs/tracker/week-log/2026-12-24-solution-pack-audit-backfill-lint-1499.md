## 2026-12-24 — Solution packs: mark backfilled audit entries, harden the SQL lint scanner

**Session type:** Code
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1499-audit-lint`

Follow-ups from the approval review of PR #1490 (ADR-022 Amendment 2), tracked in #1499.

### Done

- **`apps/worker/src/demo-pack/apply.ts`:** `ensurePlatformAuditRecorded` writes `backfilled: true` in the
  metadata of the `pack.applied` entry it backfills. A normal apply's entry is unchanged.
- **`apps/worker/src/demo-pack/lint.ts`:** `findJsonbOutboundTypes` skips single- and dollar-quoted strings,
  `--` comments and nested block comments when counting parentheses. A `$` after an identifier character
  (`col$x`) or before a digit (`$1`) is not read as a dollar quote.
- **Tests:** four new lint cases (dollar quote, tagged dollar quote, line comment, nested block comment), each
  failing on the old scanner; one for positional parameters and identifiers with `$`; the backfill test now
  checks the flag.

### Verification

- Worker typecheck and eslint clean.
- `src/demo-pack` tests: 109 of 112 pass; the three failures are the `loader.test.ts` cases that fail on Windows
  on clean `main` too (symlink EPERM, path separators).
