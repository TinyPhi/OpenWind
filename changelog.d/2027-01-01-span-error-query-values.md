## [Unreleased — failed database calls no longer send query values to the tracing backend (#1812)]

### Fixed

- **Trace errors carry the database's own message only.** With tracing on, a failed database call during on-call
  routing could send the SQL and its values to the tracing backend.
- **Notification failures in the audit log are masked.** The error summary on `notification.channel_failed` now hides
  email addresses, phone numbers and tokens, as the trace already did.
