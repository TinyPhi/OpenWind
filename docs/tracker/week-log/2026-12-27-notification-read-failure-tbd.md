## 2026-12-27 — a notification opens its ticket even when marking it read fails

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-notification-read-failure`

### Done

- Clicking an unread notification closed the panel, waited for the mark-as-read call and only then opened the ticket.
  When that call failed or timed out (8 seconds), the ticket never opened. The ticket now opens at once and the call
  runs beside it.
- "Mark all as read" showed everything as read even when the server refused it, until the next page load. When either
  call fails, the notifications it covered go back to unread.

### Good to know

- Only the notifications that were unread before the click go back, so one that was already read stays read.
- No extra message is shown: the count on the bell comes back, and server or network errors already have the banner.
