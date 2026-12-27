## 2026-12-27 — an open edit no longer carries over to the next ticket (issue to be filed)

**Session type:** Bug fix
**PR:** to be raised
**Branch:** `fix/PLAT-TBD-ticket-switch-stale-edit`

### Done

- Editing ticket A and then opening ticket B from it (parent chip, linked ticket, sub-task) showed B in edit mode with
  A's values, and Save wrote them to B. A due date typed on A in the last 400 ms was saved to B as well.
- The ticket page is now keyed by ticket id, so every ticket starts with a fresh page state. That covers the edit
  form, the pending due-date save, error messages, open dialogs and the "access request sent" message.

### Good to know

- Leaving a ticket within 400 ms of typing a due date drops that change, as closing the page already did.
- Unsaved edits are dropped without a warning when another ticket is opened, as before when leaving the page.
