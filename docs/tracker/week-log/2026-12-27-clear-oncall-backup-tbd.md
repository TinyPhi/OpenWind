## 2026-12-27 — clearing the backup or escalation manager of an on-call window takes effect

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-clear-oncall-backup`

### Done

- In the roster's edit form, "Unassign" on Backup or Escalation manager sent `undefined`, which JSON drops. The save
  succeeded and the person stayed on call. The form now sends `null` on an edit.
- `PATCH /admin/on-call-schedules/:id` accepts `null` for `backupUserId` and `escalationManagerUserId` and writes it.
  Leaving a field out still keeps the person. The primary stays required.

### Checked

- The role check, the tenant check and the team-member check skip an empty pick, so `null` needs no lookup.
- A window that is running still refuses any change of people: `null` counts as a change.
- The audit entry takes its after-values from the saved row, so it records the person as removed.

### Good to know

- Only the edited window changes. Later windows of a repeating roster are made from the team's rotation, as before.
