## 2026-12-27 — a refused action on the ticket page says why (issue to be filed)

**Session type:** Bug fix
**PR:** to be raised
**Branch:** `fix/PLAT-TBD-ticket-quick-action-errors`

### Done

- `fetchWithAuth` reports only 5xx and network failures globally. Nine actions on the ticket page dropped a 4xx: assign,
  severity, remove tag, due date, change access, unlink, ask for access, review an access request, detach from parent.
- They now show the server's message in the page's error row, as archive, restore and a refused step do. A 5xx is left to
  the global banner, so it is not shown twice.
- The change-access, unlink and review dialogs close on failure too, because the error row is behind them. On the
  "Access Restricted" screen, which covers the page, the message is shown on that screen.

### Not done

- Archive and restore still show a 5xx both in the row and in the banner, as before.
- The error row is at the top of the page and the page does not scroll to it.
