# 2027-01-01: Telemetry follow-ups for PR #1807 (#1811)

- Omitted `assignee.id` from `oncall.resolve` span attributes in `packages/automation-engine/src/actions/resolve-oncall.ts` so no user IDs are exported to an external tracing backend (G-2).
- Removed `@platform/telemetry/testing` (`packages/telemetry/src/testing.ts` and `./testing` from `packages/telemetry/package.json` `exports`) so test-only `NodeSDK` / `InMemorySpanExporter` helpers are not built into `packages/telemetry/dist/`.
- Updated `packages/telemetry/src/tracing.test.ts` and `packages/automation-engine/src/actions/oncall-otel-spans.test.ts` accordingly, asserting `assignee.id` is undefined on `oncall.resolve` spans.
