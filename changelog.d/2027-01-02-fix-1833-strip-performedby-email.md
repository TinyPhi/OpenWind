## [Unreleased — strip unmatched performer email from history API for non-staff (#1833)]

### Fixed

- **History and events API privacy (#1833).** `GET /api/entities/:id/transitions/history` and `GET /api/entities/:id/events` now strip `metadata.performedByEmail` for non-staff callers so external unmatched performer email addresses are visible only to tenant admins and agents.
