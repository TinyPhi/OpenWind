## 2026-12-27 — an edited ticket reminder is no longer lost

**Session type:** Bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-alert-edit-lost-job`

### Done

- Editing a reminder saved the new time and then removed the old queued job. If the scheduler polled between the two,
  its new job was ignored (one with the same id still existed), the row was marked done, and then the old job was
  removed. The reminder stayed "pending" and never went off.
- The old job is now removed inside the transaction, just before the commit, so the scheduler can only see the new
  row when the old job is gone.

### Good to know

- The window was short (between the commit and one Redis call, against a poll every 10 seconds), so this was rare.
- If the commit itself fails after the job was removed, the old reminder is lost instead. That needs a database
  failure at that exact moment. Removing the job in the scheduler would close this too, but changes more.
- If Redis is down, the edit waits for it. It waited before too, but now it holds a database connection and a row lock
  while waiting, so many edits during an outage could use up the pool. A plain time limit is not safe here: a removal
  that timed out would still run when Redis returns, after the rollback, and drop the old reminder.
