## 2026-12-27 — making a saved view the default keeps the other defaults

**Session type:** bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-saved-view-default`

- A user has one default saved view per entity type. `POST /saved-views` respects that. `PATCH /saved-views/:id`
  with `isDefault: true` cleared the user's default for every entity type.
- It cleared them before it looked for the view, so a wrong id answered 404 and still removed the defaults.
- The route now updates the view first and then clears the other defaults of the same entity type.
