# 2026-12-08 — A check for dead references in ADRs (#1258)

The ADR review found ADRs citing files and migrations that do not exist. This is the check; running it in CI is a `.github/` change, which is human-only.

## Done

- **`pnpm check-adr-references`** (`scripts/check-adr-references.ts`, logic in `scripts/lib/adr-references.ts`): reads `docs/decisions/ADR-*.md`, takes the repo paths and migration names cited in backticks, and fails on any that is not in the checkout. Anchors, line numbers, `::symbol` suffixes, globs, placeholders (`NNN`, `{a,b}`, `<x>`) and ranges are not reported.
- **Allow-list** (`scripts/adr-reference-allowlist.json`, a reason per entry) for what an ADR cites but the repository does not hold: planned files (`packages/line-items`, the demo-packs specs, `whatsapp-nms.ts`) and references an ADR already says are gone (`docs/roadmap.md`, `api-request-observability.md`, `check-entry-size.mjs`). An entry that **starts to exist**, or that **no ADR cites any more**, fails the check, so the list shrinks as files land and the PR that adds a file removes its entry.
- **Three real ADR errors found, recorded on the allow-list, not edited** (ADR text is a human edit): ADR-001 gives `0001_initial` and `0002_add_workflow_events` as example migration names (the real files are `0001_rls_and_tenancy` and `0002_entity_instances_soft_delete`); ADR-022 cites `0134_platform_admin_sandbox_columns`, which is `0135_...`.
- `pnpm test:scripts` runs the script tests (`tsx --test`, the convention the other script tests use). It was not wired to anything before.
- A rule in `docs/decisions/README.md`.

## Tests

- 10 tests: path normalisation, extraction (backticks only), existence (file, directory, extensionless, migration), pass, dead path and migration reported with the citing ADR, allow-listed passes, stale entry fails, unused entry fails. The check runs clean on the 29 ADRs on main.
- With stale detection disabled one test fails; with an allow-list entry removed the script exits non-zero naming the ADR. Both files restored byte-identical.

## For a human

- Add `pnpm check-adr-references` and `pnpm test:scripts` to CI (`.github/`). `scripts/lib/connector-credential.test.ts` needs `@platform/secrets` built first, so run `test:scripts` after the build step. Docs-only PRs skip package tests, so the ADR check should run on any change under `docs/decisions/`.
- Correct the three ADR errors above and drop their allow-list lines.
