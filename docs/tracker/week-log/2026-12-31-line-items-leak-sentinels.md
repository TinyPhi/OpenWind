# 2026-12-31 — Line-items isolation leak sentinels (#1674)

- **Branch:** `test/PLAT-1674-line-items-leak-sentinels`
- **Issue:** #1674
- **Change:** Replaced integer leak-sentinel prices (`18500`, `19999`, `424242`, `777001`, `888002`) with decimal sentinels (`18500.37`, `19999.73`, `424242.19`, `777001.43`, `888002.67`) across all sensitivity leak assertions in `apps/api/tests/isolation/line-items-engine.isolation.test.ts`, so random UUIDs or ISO timestamps can no longer trigger false positives.
- **Checks:** `pnpm typecheck` and `pnpm lint` passed across all 35 packages; `@platform/line-items` (172 tests) and `@platform/entity-engine` (428 tests) passed. `pnpm test:isolation` could not run locally on Windows (requires CI or WSL2).
