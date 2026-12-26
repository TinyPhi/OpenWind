## 2026-12-27 — bulk updates and direct state changes name the person who made them

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-bulk-actor`

- `PATCH /entities/bulk` did not pass the caller to the engine. The audit entry said "system", and the
  "assigned" event fell back to the record's creator, so the assignment notice named the wrong person, or was
  skipped when the creator was the new assignee. The route now passes `actorId` and `actorType`, as the single
  update does.
- `setEntityState` and `bulkSetState` were given the caller and used it for the workflow event, but wrote
  "system" in the audit entry. Both now use the caller, and "system" only when there is none.

**Not done:** old audit entries are not corrected; the log is append-only.
