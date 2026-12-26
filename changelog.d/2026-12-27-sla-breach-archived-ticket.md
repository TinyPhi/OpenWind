## [Unreleased — archived tickets no longer raise SLA breaches]

### Fixed

- **An archived ticket does not raise an SLA breach any more.** People were notified, and automation rules ran, for a ticket nobody works on. A ticket restored before its SLA runs out is not affected; one restored later raises no breach until it next enters a step with an SLA.
