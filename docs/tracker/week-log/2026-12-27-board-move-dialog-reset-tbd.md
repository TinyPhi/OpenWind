## 2026-12-27 — the board's move dialog starts fresh for every card (issue to be filed)

**Session type:** Bug fix
**PR:** to be raised
**Branch:** `fix/PLAT-TBD-board-move-dialog-reset`

### Done

- The board keeps one move dialog mounted, so a comment and field values typed for one card were still there when the
  next card was dragged, and could be sent with it. The dialog is now keyed by card and step.
- The dialog also shows a value the record already has. Before, it was built once with no record, so a required field
  always started empty.
