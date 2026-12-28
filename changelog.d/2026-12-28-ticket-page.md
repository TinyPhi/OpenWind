## [Unreleased — the ticket page keeps edits apart, explains refusals and lists every sub-task (#PULL)]

### Fixed

- **Opening another ticket while editing no longer moves your edits to it.** Before, following the parent, a linked ticket or a sub-task kept the edit form open with the first ticket's values, and Save wrote them to the second ticket. A due date typed just before the switch could also be saved to the wrong ticket.
- **The ticket page now tells you when an action is refused.** Assigning, changing severity, due date or access, removing a tag or link, detaching from the parent, and asking for or reviewing access used to fail without a message.
- **A ticket with more than 50 sub-tasks or linked tickets now shows all of them.** The closed/total progress counted only the first 50 sub-tasks.
