## 2026-12-27 — emptying an optional field on an admin form is saved

**Session type:** Bug fix
**PR:** to be raised
**Issue:** to be filed
**Branch:** `fix/PLAT-TBD-clear-optional-admin-fields`

### Done

- Four admin forms sent `undefined` for an emptied field. JSON drops it, so the save succeeded and the old value came
  back. On an edit the forms now send `null`, and the four PATCH routes accept it:
  - service: description, team
  - team: description
  - notification policy: team and workflow (back to "any")
  - schedule rule: description, workflow
- Leaving a field out of the request still keeps the stored value. Creating is unchanged.

### Good to know

- Taking the workflow off a schedule rule re-resolves its entity type to the tenant's ticket type, the same as creating
  a rule with no workflow (`docs/specs/schedule-rules-mandate-fields.md` R7). A rule that never had a workflow keeps
  the type it was made with, because the form sends the empty workflow on every save.
- Widening a policy to "any" can meet an existing policy with the same scope and severity; that is the existing 409.
- All seven columns are nullable already, so there is no migration.
