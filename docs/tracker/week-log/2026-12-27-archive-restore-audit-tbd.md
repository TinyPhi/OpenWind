## 2026-12-27 — archiving and restoring a ticket is written to the audit log

**Session type:** Bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-archive-restore-audit`

### Done

- Deleting a ticket wrote an audit entry; archiving and restoring one wrote nothing, so nobody could see who did it.
  Both now write one entry per ticket changed, sub-tickets included, in the same transaction.
- An archive is stored as `deleted` and a restore as `restored`. The database already allows both, so there is no
  migration. Field values go through the same redaction as every other entry.

### Good to know

- `GET /admin/audit` returns the new entries. No screen in the admin UI lists them yet: the Access Logs panel shows
  API key calls only.
- Archive and delete both read `deleted` in the log. A separate `archived` action would need a migration.
- Tickets archived or restored before this change get no entry.
