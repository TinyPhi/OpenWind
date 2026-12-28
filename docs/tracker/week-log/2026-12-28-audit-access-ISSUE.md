# 2026-12-28: who changed a ticket, and what a workflow admin can open (#ISSUE)

**PR:** #PULL

- `PATCH /entities/bulk` did not pass the caller to the engine. The audit entry said "system", and the "assigned"
  event fell back to the ticket's creator, so the notice named the wrong person or was skipped. It now passes
  `actorId` and `actorType`, as the single update does.
- `setEntityState` and `bulkSetState` used the caller for the workflow event but wrote "system" in the audit entry.
  Both now write the caller, and "system" only when there is none.
- Archiving and restoring wrote no audit entry. `archiveEntity` and `restoreEntity` now write one per ticket changed,
  sub-tickets included, in the same transaction, redacted like every other entry. An archive is stored as `deleted`
  and a restore as `restored`; the database allows both already, so there is no migration.
- `list-children.ts`, `list-alerts.ts` and `create-alert.ts` used `hasEntityReadAccess`, which leaves out the admins of
  the ticket's workflow. They now use `hasEntityAccess`, like `GET /entities/:id` and as
  `docs/specs/workflow-ownership-admin.md` says for every record-level route. The member name masking of #1689 stays.
- The two alert routes pass errors to `handleEntityError`, so a ticket whose workflow is gone answers 404, not 500.

**Good to know**

- Old audit entries are not corrected or added: the log is append-only.
- Archive and delete both read `deleted`. A separate `archived` action would need a migration.
- `GET /admin/audit` returns the new entries.
- Editing or cancelling an alert stays with the person who made it.
