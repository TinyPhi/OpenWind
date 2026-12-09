# 2026-12-09 — Debt batch 3, part 1: the small consolidation items (#1313)

## Done

- **#1209 S2.** `FAR_FUTURE` was copied into three API Keys page tests (`edit`, `index`, `detail`). It now lives in `apps/admin-ui/src/pages/api-keys/test-fixtures.ts` with its explanation. The 53 tests of that folder pass.
- **#1296 S2.** The bootstrap-image check refuses more than global installs: `npx`, `pnpm dlx`, `yarn dlx`, `bunx` and any `@latest` (for example `corepack prepare pnpm@latest`), because each pulls whatever is newest that day. Three new tests, plus one that a path merely containing `npx` is not mistaken for the command. A command quoted in an `echo` is also flagged: that fails safe, and quoting must not be a way round the rule.

## Decided, not changed

- **#1296 S1** (`check-bootstrap-image.ts` is compiled as package code). It sits beside `check-prod-compose.ts` in `packages/openbao-deploy/src`, which has the same shape and the same tests. Moving only one would make the package less consistent, not more. Closed as won't fix.
- **#659 S1** (`service_id` is snake_case in an otherwise camelCase `TemplateSchema`). The template is stored JSON in `schedule_rules`, so renaming it means a data migration and a compatibility reading for old rows, for a naming tidiness. Not worth it alone; revisit if the template shape changes for another reason. Closed as won't fix.

## Not in this part

- **#1298 S1 / #1300**, the shared validators for demo-pack apply and the API routes, is its own change.
