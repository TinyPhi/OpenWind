# 2026-12-27 — integration contract T19 follow-up: require `kind: "write_back"` mark (#1708)

**Track:** 3A (integration layer).
**Issue:** #1708 (follow-up from `abmish`'s non-blocking review note on merged PR #1692; part of #1610 / integration contract T19, R4, ADR-012 Amendment 2 C8).

## Done

- Added `assertWriteBackAction()` in `packages/connector-sdk/src/write-back.ts` and exported it from `packages/connector-sdk/src/index.ts` so any runtime caller shares one fail-closed check.
- Added optional `deliveryKind?: "write_back"` on `ConnectorOutboundJobData` in `apps/worker/src/connector-outbound-worker.ts`.
- Added `enqueueWriteBackDelivery()` wrapping `enqueueConnectorDelivery()` to unconditionally stamp `deliveryKind: "write_back"` and validate `WriteBackPayloadSchema` before writing to BullMQ.
- Wired `assertWriteBackAction()` in `processJob()` immediately after resolving the action (before redaction lookup, `assertEgressAllowed`, and `decryptCredential`). On failure, `payloadForDeadLetter` is replaced with `{ withheld: true, reason: "missing_write_back_mark" }` so raw fields are never persisted in `dead_letter_events`.
- Added unit tests in `packages/connector-sdk/src/write-back.test.ts` and `apps/worker/src/connector-outbound-worker.test.ts`.

## Not done

- **#1610 stays open:** T19 worker emission wiring, T21 (`#1599`) `free_text_note` withholding, and named connectors (`#368`) remain blocked on T7 (`#1604`), T21 (`#1599`), and `#368`.
- Isolation / e2e tests are not applicable (no DB table, migration, column, or HTTP route changed); Windows runs isolation/e2e in CI or WSL2.
