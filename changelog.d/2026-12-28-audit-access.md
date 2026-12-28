## [Unreleased — the audit log names who changed a ticket, and workflow admins see all its parts (#1772)]

### Fixed

- **The audit log names the person behind a bulk update or a direct state change.** These entries said "system". Assigning tickets in bulk also told the new assignee that the ticket's creator had assigned them, or sent no notice when the creator was the new assignee.
- **The audit log says who archived or restored a ticket.** One entry is written for the ticket and for each sub-ticket archived or restored with it (`deleted` and `restored`). Before, only a delete was recorded.
- **A workflow admin can see a ticket's sub-tickets and alerts, and set an alert.** Without the agent or admin role they could open the ticket, but these parts answered "not found".
