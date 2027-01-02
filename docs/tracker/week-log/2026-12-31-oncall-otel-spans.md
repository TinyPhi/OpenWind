# 2026-12-31: On-call routing OTel spans (T40, #570) and T29 split (#1806)

- Split T29 (SMS via NMS and optional voice channel) out of #570 into #1806 so #570 can close with T40.
- Added `getTracer`, `withSpan`, and `sanitizeSpanErrorMessage` in `packages/telemetry/src/tracing.ts` (and `setupInMemoryTracing` in `packages/telemetry/src/testing.ts`). `sanitizeSpanErrorMessage` masks E.164 phone numbers and redacts emails/tokens/secrets via `@platform/logger`'s `scrubString`.
- Instrumented `executeResolveOncallAction` with an `oncall.resolve` span (`tenant.id`, `team.id`, `schedule.id`, `assignee.id`, `outcome`) and `executeDispatchSeverityNotificationAction` with a `notification.dispatch_severity` parent span and per-channel `notification.send_channel` child spans (`tenant.id`, `ticket.id`, `severity`, `channel`, `policy.id`, `outcome`).
- Channel failures record only on their own child span with sanitized error status and never affect sibling channels or the ticket write.
- Added unit tests with an in-memory span exporter in `packages/telemetry/src/tracing.test.ts` and `packages/automation-engine/src/actions/oncall-otel-spans.test.ts`.
