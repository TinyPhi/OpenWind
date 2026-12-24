## [Unreleased — due dates fire for sub-tickets and restored tickets, and an overdue job runs once (#1501, #1502, #1503)]

### Fixed

- **A sub-ticket's due date now schedules its overdue and approaching signals.** A sub-ticket created through the child ticket path (the ticket page, the API, the `create_child` automation action, third-party children) stored its due date but never wrote the scheduled row, so nothing fired for it until its due date was next edited. It now writes the row in the same transaction as the sub-ticket.
- **Restoring an archived ticket schedules its due date again.** Archiving cancels the pending signals; restoring now writes a fresh one for the ticket and for each restored sub-ticket whose due date is still ahead. A due date that has already passed is not re-armed.
- **Restoring an archived ticket works.** `restoreEntity` bound a raw timestamp into a SQL template that the database driver cannot take, so the restore call failed with a driver error against a real database. No test ran it against one. It now matches the archive batch through the column, and a test restores for real.
- **The overdue and approaching jobs write one event per ticket and due date.** A stalled-job retry, a re-add after a Redis flush, or a restore that left two jobs for the same date could write `entity.due_date_overdue` twice, so a rule on that trigger ran twice, or `entity.due_date_approaching` twice, so the people on the ticket got two warnings. Each job now skips when its event already exists for that ticket and date, and two jobs for the same ticket take turns.
