## [Unreleased — a restored ticket that is past due fires its overdue event at once (#1509 S-1)]

### Changed

- **Restoring an archived ticket now schedules its due date even when the date has passed.** Until now only a due date still ahead was re-armed, so a ticket restored after its due date never got an overdue event and no rule on that trigger ran. It is armed like any other, and the overdue event is written at once. This covers the restored ticket and each restored sub-ticket.
- **The due-date scheduler counts how late an event is from when it was written, not only from the due date.** An event written after its due date, which is what a restore of a past-due ticket produces, is no longer dropped as stale. An event the scheduler itself left unseen for more than 48 hours is still dropped.
- **A ticket whose overdue event for that due date was already written before it was archived gets no second one.** The overdue job's existing check handles this.

### Heads-up

- The overdue job does not look at the ticket's workflow state. A ticket that was already closed when it was archived fires its overdue event too when it is restored with a past due date, and so would any rule on that trigger. The overview's overdue count already leaves closed tickets out; the event does not.
