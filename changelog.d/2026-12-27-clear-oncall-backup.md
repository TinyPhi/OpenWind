## [Unreleased — an on-call backup can be removed]

### Fixed

- **Removing the backup or the escalation manager from an on-call schedule works.** The save looked successful, but the person stayed on call and kept being alerted.
- `PATCH /admin/on-call-schedules/:id` accepts `null` for `backupUserId` and `escalationManagerUserId` to take the person off the window.
