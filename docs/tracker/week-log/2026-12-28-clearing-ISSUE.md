# 2026-12-28 — emptied fields on admin forms are saved (#ISSUE)

- Five admin forms sent `undefined` for an emptied field. JSON drops it, so the save succeeded and the old value stayed. On an edit the forms now send `null`, and the five PATCH routes accept it:
  - on-call window: backup, escalation manager (the primary stays required)
  - service: description, team
  - team: description
  - notification policy: team, workflow (back to "any")
  - schedule rule: description, workflow
- Leaving a field out still keeps the stored value. All the columns are nullable already, so there is no migration.
- Notification policy PATCH: `partial()` keeps a field's default in Zod 4, so a PATCH with only `channels` also reset the two notify flags. The update schema now declares them without a default.

**Good to know**

- A running on-call window still refuses any change of people, removal included. Later windows of a repeating roster are still made from the team's rotation, so they can have a backup again.
- Taking the workflow off a schedule rule sets its entity type back to the tenant's ticket type, as when creating a rule with no workflow (`docs/specs/schedule-rules-mandate-fields.md` R7). A rule that never had a workflow keeps its type.
- Widening a policy to "any" can meet an existing policy with the same scope and severity: that is the existing 409.
- The audit entry of a schedule rule edit records only the status, as before, so a cleared workflow does not show there. The other four record the old and new values.
- Checked with unit, page and isolation tests; the isolation tests clear the fields on a real Postgres. Not run in a browser.
