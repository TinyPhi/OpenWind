## 2026-12-28 — three fixes on the ticket page (#ISSUE)

**Session type:** Bug fix
**PR:** #PULL
**Branch:** `grp/01-ticket-page`

All three are in `apps/admin-ui/src/pages/customer/record-detail.tsx`.

### Done

- **An open edit stays with its ticket.** Opening ticket B from ticket A while editing showed B in edit mode with A's
  values, and Save wrote them to B. A due date typed on A just before the switch was saved to B. The page is now keyed
  by ticket id, so every ticket starts with fresh page state.
- **A refused action says why.** `fetchWithAuth` puts only a 5xx in the global banner, and nine actions dropped a 4xx:
  assign, severity, remove tag, due date, change access, unlink, ask for access, review an access request, detach from
  parent. They now show the server's message in the page's error row, or on the "Access Restricted" screen when that
  covers the page.
- **All sub-tasks and linked tickets load.** The page read only the first 50 rows of each list, and the closed/total
  progress counted only those. It now asks for 100 at a time (the API's maximum) and follows the cursor to the end.

### Good to know

- The change-access, unlink and review dialogs now close on failure too, because the error row is behind them.
- Unsaved edits are dropped without a warning when another ticket is opened. A due date typed less than 400 ms before
  the switch is not saved.
- If any page of a list fails, that whole list shows as empty.
- Linked tickets are still looked up one by one, so a ticket with very many links makes that many requests.

### Not done

- Archive and restore still show a 5xx both in the row and in the banner.
- The error row is at the top of the page and the page does not scroll to it.
