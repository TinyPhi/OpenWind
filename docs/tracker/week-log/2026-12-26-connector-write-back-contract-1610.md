# 2026-12-26 — integration contract T19, PR 1: write-back contract and SDK guards

**Track:** 3A (integration layer).
**Issue:** #1610 (integration contract T19; R4, D1, V1; ADR-012 Amendment 2 C8). Also verified blockers for #1608 (T13) and #1609 (T14).

## Done

- Verified GitHub status and `origin/main` codebase state for #1608 (T13), #1609 (T14), and #1610 (T19). All three remain blocked end-to-end on upstream work (`#1237`, T21 `#1599`, T3 PRs B–C `#1600`, T4 `#1601`, T5 `#1602`, T7 `#1604`, T10 `#1606`, and `#368`).
- Owner approved slicing out the unblocked pure SDK contract slice of #1610 (PR 1) and confirmed using a dedicated tenant-scoped `inbound_webhook_connections` table for #1609 (T14) once its blockers land.
- Added `packages/connector-sdk/src/write-back.ts`:
  - `WriteBackPayloadSchema` (strict Zod schema for `state`, nullable/optional `note` ≤ 4000 chars for T21 withholding compatibility, https-only credential-free `link` ≤ 2048 chars, positive integer `sequence`).
  - `assertWriteBackOutputSchema()` — fails closed on non-`z.object()` schemas, `.passthrough()` / `.catchall(...)`, or any declared key outside `{ state, note, link, sequence }`.
- Added optional `kind?: "write_back"` on `ActionDefinition` (`types.ts`).
- Wired `assertWriteBackOutputSchema()` into `registerConnector()` (`registry.ts`) before mutating the registry map (atomic failure — never partially registers).
- Wired `WriteBackPayloadSchema.safeParse(candidate)` (raw candidate, not stripped `parsed.data`) into `validateActionOutput()` (`outbound-envelope.ts`) when `action.kind === "write_back"`.
- Exported the new schema, constants, type, and helper from `packages/connector-sdk/src/index.ts`.
- Added unit tests in `packages/connector-sdk/src/write-back.test.ts`.

## Not done

- Worker wiring for write-back emission, T21 `free_text_note` register withholding, and health failure recording wait on T7 (`#1604`), T21 (`#1599`), and `#368`.
- #1608 (T13) and #1609 (T14) remain blocked on their upstream issues.
- Isolation / e2e tests are not applicable to this pure SDK PR (no DB table, migration, or route changes); Windows runs isolation/e2e in CI or WSL2.
