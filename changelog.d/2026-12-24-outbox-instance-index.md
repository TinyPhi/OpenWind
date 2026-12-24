## [Unreleased — an index for the due-date and SLA "already written" checks (#1509, #1510)]

### Changed

- **Migration `0188` adds `outbox_events_instance_idx`** on `outbox_events (tenant_id, event_type, payload ->> 'instanceId')`. The overdue and approaching due-date jobs and the SLA breach job each check the outbox for an event they may already have written, and until now each check read the tenant's whole outbox. They now read only the rows for one instance and one event type. Clearing a pending due-date row on a reschedule uses the same index.
- **Operators:** building the index holds a write lock on `outbox_events` for the length of one scan of the table, so event writes pause for that time. The migration fails after 5 seconds if it cannot get the lock, and can be re-run. Apply it in a quiet period on a large installation.

### Not in this change

- No behaviour change: the same events are written and the same jobs run.
