# 2026-12-28: five fixes on the admin screens (#ISSUE)

- **Workflow settings:** a refused save of the sub-task limits, the workflow admins, the active switch or the auto-grant switch shows the server's message in the page's error banner. The next of these saves clears it.
- **Notification bell:** the ticket opens at once and the mark-as-read call runs beside it. If marking one or all as read fails, the notifications that were unread go back to unread.
- **Roster:** the week, its days and the previous/next buttons use the file's `addCalendarDaysLocal` instead of adding 24-hour days, so a clock change no longer shifts them. The page still uses the browser's timezone.
- **Automation wizard:** a rule that cannot be loaded shows "Failed to load rule" and a Back button, not an empty edit form.
- **Translations:** `relativeTime` in `lib/format.ts` and the New Service button read existing keys. Those keys still hold English in all 11 languages, so nothing changes on screen yet.

Not done: a refused reorder of the workflow steps still reverts without a message, and "Last synced" on the org chart is still English in the code.
