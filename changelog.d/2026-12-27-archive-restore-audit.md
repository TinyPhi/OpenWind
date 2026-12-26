## [Unreleased — archiving and restoring a ticket is in the audit log]

### Fixed

- **The audit log says who archived or restored a ticket.** One entry is written for the ticket and for each sub-ticket archived or restored with it (`deleted` and `restored`). Before, only a delete was recorded.
