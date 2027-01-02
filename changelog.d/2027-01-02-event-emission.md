## [Unreleased — event emission and per-item sequences (#1604)]

### Added

- **Event subscription emission & per-item sequences (#1604, Contract T7).**
  - Added strict contract envelope schemas (`validateEventSubscriptionData`) in `@platform/connector-sdk` ensuring outbound `work_item.*` webhooks never carry domain fields or raw internal user IDs.
  - Implemented atomic per-work-item monotonic sequence numbering (`work_item_event_sequences`) and idempotent outbox fan-out (`fanOutSubscriptions`) with `workflowIds` filtering, C1 service reachability checks, `held` delivery buffering, stale queued delivery sweeping, and GDPR erasure coverage.
  - Mapped `work_item.transitioned` `comment` to `free_text_note` in the outbound personal-data catalog so transitions with comments require `free_text_note` coverage (otherwise `comment` is withheld as `null`). Existing subscriptions to `work_item.transitioned` created under #1809 will require re-approval for `free_text_note`.
