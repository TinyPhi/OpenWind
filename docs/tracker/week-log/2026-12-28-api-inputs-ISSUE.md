## 2026-12-28 — four API input fixes: list filters, timezones, record ids, default views (#ISSUE)

**Session type:** Bug fix
**Branch:** `grp/06-api-inputs`

### Done

- **"false" read as true.** `includeRevoked` on `GET /api-keys` and `includeDeleted` on `GET /admin/schedule-rules` used
  `z.coerce.boolean()`, which reads any non-empty text as true. Both now accept only `true` and `false`, as
  `GET /entities` does.
- **Misspelled timezones.** `canonicalizeTimezone` put a capital on every word, so `America/Port-au-Prince` was stored as
  `America/Port-au-prince` and the settings page did not find it in its list. The spelling now comes from
  `Intl.supportedValuesOf("timeZone")`, looked up under the same name, so no zone is swapped for an alias (#1158 G1).
- **Malformed record ids.** The entities router now checks the ids once for all `/entities/:id` routes, after sign-in, and
  answers 400 naming the parameter. The test reads the routes from the router, so a new route with an unchecked id fails it.
- **Default saved view.** `PATCH /saved-views/:id` with `isDefault: true` cleared the user's default for every entity type,
  even when the view was not found. It now updates the view first and then clears only the defaults of the same type.

### Good to know

- Another value for the two filters, such as `1`, meant true and now answers 400. The admin screens send `true` or nothing.
- A malformed record id is refused before the role check, so a user without the role gets 400 instead of 403 for it.
- `userId` in `/entities/:id/access/:userId` is a sign-in subject, not a UUID, and is not checked.
- A timezone that is already stored misspelled is corrected at the next save.
