## [Unreleased — an old SLA job no longer raises a breach for a later stay in the same state (#1494)]

### Fixed

- **An SLA job left over from an earlier stay in a state no longer raises a breach for a later stay.** When an instance entered an SLA state, left it and came back, the first stay's job could already be queued, because leaving the state only cancels timers the scheduler has not queued yet. That old job fired at the first stay's deadline, found the instance in the state again, and raised a breach before the new stay's own SLA had passed; the new stay's job then raised a second one. The breach check now skips a job when a newer scheduled row exists for the same instance and state, and the newer stay's job raises its own breach.
