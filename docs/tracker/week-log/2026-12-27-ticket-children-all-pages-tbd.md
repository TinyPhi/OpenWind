## 2026-12-27 — the ticket page loads every sub-task and linked ticket (issue to be filed)

**Session type:** Bug fix
**PR:** to be raised
**Branch:** `fix/PLAT-TBD-ticket-children-all-pages`

### Done

- The children and relations lists return 50 rows unless asked for more, and the ticket page never asked. A ticket with
  more showed only the first 50, and the closed/total progress counted only those. A workflow may allow 100 sub-tasks.
- The page now asks for 100 at a time (the API's maximum) and follows the cursor to the end.
- A row the API lists again on the next page is shown once.

### Good to know

- If any page fails, the list shows as empty, as it did before when the only request failed.
- Linked tickets are still looked up one by one, so a ticket with very many links makes that many requests.
