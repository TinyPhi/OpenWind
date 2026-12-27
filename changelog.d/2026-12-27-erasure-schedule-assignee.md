## [Unreleased — erasure covers the assignee of scheduled work (#1713)]

### Security

- Erasing a user now replaces their id inside schedule rule templates, as assignee or as a field value. A rule that
  named them as assignee logs failed runs until an admin picks another. The user data export includes those rules.
