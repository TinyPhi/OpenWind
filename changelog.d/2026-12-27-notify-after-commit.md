## [Unreleased — rule notifications are sent after they are saved (#1695)]

### Fixed

- A notification made by an automation rule is now queued for sending only after it is saved. A rule that ran longer
  than a few seconds could leave the notification saved but never sent. Sending now starts with the next outbox poll,
  about two seconds later.
