## 2026-12-27 — a malformed id on the entity routes answers 400

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-entity-id-check`

- `/entities/:id` and the routes below it passed the id straight to a `uuid` column, so a malformed id ended in a
  database error and a 500. The same was fixed for notification failures (#901), registered services (#1532) and API keys
  (#1538).
- `routes/entities/index.ts` now checks the ids once for all these routes, after sign-in and before the handler, and
  answers 400 `VALIDATION_ERROR` naming the parameter. Checking in the router keeps the 45 handlers as they are.
- `userId` in `/:id/access/:userId` is a sign-in subject, not a UUID, and is not checked.
- The test reads the routes from the router, so a new route with an unchecked id fails it.

**Changed order:** a malformed id is now refused before the role check, so a user without the role gets 400 instead of
403 for it. With a well-formed id nothing changes.
