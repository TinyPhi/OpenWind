## [Unreleased — changing one field of a notification policy keeps the others (#TBD)]

### Fixed

- **A partial change to a notification policy no longer resets its two flags.** A `PATCH /admin/notification-policies/:id` without `notifyBackup` and `notifyEscalationManager` turned the first on and the second off. The admin screen always sends both, so only API callers were affected.
