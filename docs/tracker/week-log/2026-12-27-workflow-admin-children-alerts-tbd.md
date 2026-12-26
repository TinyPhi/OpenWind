## 2026-12-27 — a workflow admin can open a record's children and alerts

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-workflow-admin-children-alerts`

- `GET /entities/:id` uses `hasEntityAccess`, which lets in the admins of the record's workflow. Its sub-routes
  `list-children.ts`, `list-alerts.ts` and `create-alert.ts` used `hasEntityReadAccess`, which does not. A
  workflow admin with the plain "user" role opened the record, but got 404 for its sub-tickets and alerts.
- They now use `hasEntityAccess`, the function `docs/specs/workflow-ownership-admin.md` names for every
  record-level route. PR #155 made the same change for events, relations, transitions and history, and left these
  three out.
- The two alert routes now pass errors to `handleEntityError`, as the other callers of `hasEntityAccess` do, so
  a record whose workflow is gone answers 404 and not 500.

**Unchanged:** editing or cancelling an alert stays with the person who made it.
