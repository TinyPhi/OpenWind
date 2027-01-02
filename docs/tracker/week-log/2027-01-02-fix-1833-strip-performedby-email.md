# 2027-01-02 — Strip `metadata.performedByEmail` from history/events API for non-staff (#1833)

Follow-up from PR #1808 (`@abmish` approval review).

## Summary

- Added `stripPerformedByEmailForNonStaff(roles, metadata)` in `apps/api/src/lib/member-details.ts`.
- Applied the helper in both `GET /:id/transitions/history` (`apps/api/src/routes/entities/list-workflow-events.ts`) and `GET /:id/events` (`apps/api/src/routes/entities/list-events.ts`) so non-staff viewers (`roles` lacking `admin` and `agent`) do not receive `metadata.performedByEmail`, while `admin` and `agent` viewers continue to see it.
- Added unit and API route tests in `member-details.test.ts`, `list-events-member-names.test.ts`, and `list-workflow-events.test.ts`.

## Security Review

- **Scope:** `apps/api/src/lib/member-details.ts`, `apps/api/src/routes/entities/list-workflow-events.ts`, `apps/api/src/routes/entities/list-events.ts`.
- **Controls:** Both endpoints retain `withTenantContext` + `hasEntityAccess`; `stripPerformedByEmailForNonStaff` strips `metadata.performedByEmail` server-side for non-staff callers without extra DB queries or schema changes.
