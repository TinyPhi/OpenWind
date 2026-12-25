## 2026-12-24 — validate `:id` on the registered-services routes (#1532)

**Session type:** Fix
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1532-registered-services-uuid`, based on `feat/PLAT-1473-service-keys-pr2` (PR #1524), the
only branch where these routes exist.

Low-severity follow-up from the security review of PR #1524.

### Done

- Both `:id` routes validate the id with `zValidator("param", z.object({ id: z.guid() }))`, the pattern
  `admin/labels.ts` uses, and read it from `c.req.valid("param")`. A bad id gets `400 VALIDATION_ERROR` before
  any query.
- Unit tests for three malformed ids on each route, asserting the 400, no select, no update and no audit entry.
  They fail against the old route.
