## [Unreleased — SLA breaches can fire again (#1485)]

### Fixed

- **A workflow state's SLA now raises a breach.** The SLA scheduler named each breach job `sla:{id}`, and BullMQ refuses a job id with a colon, so every scheduler pass failed and no breach job was ever queued, for any workflow. The id is now `sla-{id}`.

### Upgrade note

- **Breaches were missed while this was broken.** No SLA breach was raised for any workflow in that time. Events still waiting when you upgrade are picked up on the next pass: those less than 48 hours overdue fire at once, so expect a burst of breach notifications on the first pass after deploy. Events more than 48 hours overdue are not raised late; they are written to `dead_letter_events` with the error "SLA event exceeded stale threshold". To list them, and decide whether to tell customers, follow [SLA breaches missed while the scheduler was broken](../docs/runbooks/sla-missed-breaches.md).
