## [Unreleased — SLA breaches can fire again (#1485)]

### Fixed

- **A workflow state's SLA now raises a breach.** The SLA scheduler named each breach job `sla:{id}`, and BullMQ refuses a job id with a colon, so every scheduler pass failed and no breach job was ever queued, for any workflow. The id is now `sla-{id}`. SLA events that were still waiting when you upgrade are picked up on the next pass; any more than 48 hours overdue are dead-lettered as before.
