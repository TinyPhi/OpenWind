## [Unreleased — event subscriptions infrastructure (#1237)]

### Added

- **Event subscriptions infrastructure (#1237).** Tenant admins can register webhook subscriptions
  (`/event-subscriptions`) and registered services can register their own single subscription
  (`/api/v1/event-subscription`, subject to admin approval) with OpenBao-encrypted HMAC signing
  secrets, 24-hour dual-`v1` secret rotation, non-destructive disable/enable kill switches,
  per-subscription rate limiting, 7-day held-event buffering, and outbound personal-data register
  tracking.
- **ADR-010 OQ-5 monitoring.** Added the `outbound_delivery_attempts_total` counter across
  `automation_webhook`, `connector_outbound`, and `event_subscription` delivery paths.

### Changed

- **`assertEgressAllowed` now honors `SSRF_BLOCK_CIDRS`.** Both event subscriptions and the
  existing connector outbound delivery worker pass operator-configured blocked CIDRs into
  `@platform/connector-sdk`'s egress guard.
