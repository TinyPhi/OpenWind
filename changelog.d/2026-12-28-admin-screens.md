## [Unreleased — admin screens show failures and keep the right week (#ISSUE)]

### Fixed

- **A refused save on the workflow settings page shows the reason.** The sub-task limits, workflow admins, active switch and auto-grant-on-mention switch gave no message before.
- **Clicking a notification opens its ticket even when it cannot be marked as read.** If marking one or all as read fails, they show as unread again.
- **The on-call roster keeps Monday to Sunday across a clock change.** Paging forward past an autumn change moved the view to Sunday to Saturday until the page was reloaded.
- **An automation rule that cannot be loaded shows an error.** An empty edit form opened before, and saving it would have replaced the real rule.
