## [Unreleased — due date edits are audited, and the automation wizard offers the overdue trigger (#1507)]

### Added

- **Every change to a ticket's due date is now in the audit log.** Each entry names who made the change, the old date, the new date and the time. It covers a single edit with other fields, an edit of only the due date, and both bulk edits. Before this, an edit of only the due date wrote no audit entry at all, and the other edits left the date out of theirs.
- **The automation wizard offers an "Overdue" trigger.** A rule on it runs once, when a ticket passes its due date. If the due date is changed first, it runs at the new date instead. You pick the entity type, as for "Record created".

### Fixed

- **The automation API accepts `entity.due_date_overdue` as a trigger type.** It was refused, so no rule could be built on the overdue event from the UI or the API.

### Not in this change

- An assignee or state change on its own still writes no audit entry. Only due date edits were added.
- The "Overdue" trigger has not been checked in a browser on a running stack; it is covered by component and API tests.
