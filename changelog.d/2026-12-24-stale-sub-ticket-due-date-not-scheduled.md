## [Unreleased — a sub-ticket created with a long-past due date no longer fires overdue (#1530 G-1)]

### Fixed

- **A sub-ticket created with a due date more than 48 hours in the past is not scheduled.** Since #1530 the scheduler fires any row written after its due date at once, so such a sub-ticket would have raised an overdue event, and run every rule on that trigger, the moment it was created. A date less than 48 hours past, or ahead, is scheduled as before.
- **The 48-hour limit is one value, shared by the create path and the scheduler,** so the two cannot drift apart.

### Heads-up

- Only the sub-ticket path accepts a past due date. Creating a ticket, bulk create and editing a due date already refuse one, so an import through those paths cannot fire a burst of overdue events.
- Restoring an archived ticket still fires overdue at once for a past-due date, and so for each restored descendant. Restoring an old archive with many past-due sub-tickets fires them all together.
