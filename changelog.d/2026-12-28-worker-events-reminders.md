## [Unreleased — worker fixes for SLA breaches, reminders, rule notifications and old events (#1769)]

### Fixed

- **An archived ticket does not raise an SLA breach any more.** People were notified, and automation rules ran, for a ticket nobody works on. A ticket restored before its SLA runs out is not affected; one restored later raises no breach until it next enters a step with an SLA.
- **A ticket reminder is not lost when you edit it.** In rare cases an edited reminder stayed pending and never went off, because its new schedule was dropped at the moment the old one was removed. While Redis is down, an edit now fails after 2 seconds with a 503 and changes nothing.
- **Two `notify` actions to the same person in one automation rule both arrive.** Only the first one was delivered.
- **Old internal event rows are deleted after the retention window.** Rows for comments, access changes, severity changes, errors and new records stayed in `outbox_events` forever, although retention gives delivered rows 90 days (`RETENTION_DEFAULT_DAYS`). The first daily sweep after the upgrade removes the backlog in batches, so expect it to delete more rows than usual once.
