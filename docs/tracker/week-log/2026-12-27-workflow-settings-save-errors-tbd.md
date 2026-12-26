## 2026-12-27 — a refused save on the workflow settings page says why

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-workflow-settings-save-errors`

### Done

- Four saves on the workflow settings tab swallowed their error: the sub-task limits, the workflow admins, the active
  switch and the auto-grant-on-mention switch. The API client shows only server and network errors by itself, so a
  refusal (a 4xx) looked like nothing had happened, or like a save.
- They now show the server's message in the page's existing error banner, and a new try clears the old message.

### Not done

- Dragging the steps into another order still puts them back without a message when the save is refused.
