## [Unreleased — the retention sweep deletes delivered events it used to keep forever]

### Fixed

- **Old internal event rows are deleted after the retention window.** Rows for comments, access changes, severity changes, errors and new records stayed in `outbox_events` forever, although retention gives delivered rows 90 days (`RETENTION_DEFAULT_DAYS`). The first daily sweep after the upgrade removes the backlog in batches, so expect it to delete more rows than usual once.
