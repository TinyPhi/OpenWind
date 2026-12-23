## 2026-12-24 — A guard against module names in engine and app code (#1475)

**Session type:** Code (developer tooling)
**Issue:** #1475
**Branch:** `chore/PLAT-1475-module-name-guard`

The engines and apps must not know a module by name (ADR-004, ADR-020), but nothing checked it: a reviewer had to
notice a module slug in `packages/` or `apps/` while reading a diff.

### Done

- `scripts/check-module-names.ts` (`pnpm check-module-names`) reads the slugs from `modules/*` and counts them in the
  source of every `packages/<name>/src` and `apps/<name>/src`. Tests, `.d.ts` files, `tests/` directories and comments
  are not counted. Every spelling of a multi-word slug counts (`vendor-approval`, `vendor_approval`,
  `vendorApproval`).
- `scripts/module-name-baseline.json` records today's 27 hits in 7 files, each with a reason. It can only shrink: a new
  hit fails, and an entry whose hits went down or away fails until it is lowered or removed
  (`pnpm check-module-names --shrink`).
- The check runs in `pnpm pr:preflight` and in the local `pnpm ci` chain. CI enforces it through `pnpm test:scripts`,
  which now includes a test that scans this repository against the baseline, so no `.github/workflows/` change was
  needed.

### Good to know

- **Real hits are few.** An `rg` over the same folders finds 25 files, but 18 hold a module word only in a comment. Of
  the 7 baselined files, two are false positives of the word (Zitadel's `/projects/` API path and a `crm` connector
  category in the SDK), one is the module catalogue itself, two are vendor-approval operator scripts, and two are
  hand-copied per-module maps: the module page's icon, label and preview maps (the module manifest replaces them) and the
  sandbox sample-data plan (check whether demo packs make it unnecessary).
- Nothing was found that needs an engine fix, so no follow-up issue was filed. If a later hit is an engine leak, fix it
  rather than baseline it.
- A module name in a comment is not counted, by choice: the rule is about code that depends on a module.

### Verification

- `pnpm test:scripts`: 206 pass. `pnpm typecheck:scripts`: pass. `pnpm check-module-names`: OK; a probe file with a
  module name made it exit 1, and it passed again once the probe was removed.
