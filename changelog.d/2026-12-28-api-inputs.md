## [Unreleased — API fixes for list filters, timezones, record ids and default views (#ISSUE)]

### Fixed

- **`includeRevoked=false` on `GET /api-keys` and `includeDeleted=false` on `GET /admin/schedule-rules` leave those rows out.** The word "false" was read as true. A value other than `true` or `false`, such as `1`, used to count as true and is now refused with a 400.
- **Every timezone in the settings list can be kept as the organization's default.** Zones such as Port-au-Prince, Dar es Salaam and McMurdo were saved misspelled, so the settings page did not show the choice. If this happened to you, choose the timezone again and save.
- **A malformed id in an `/entities/…` address answers 400 and names the wrong part.** It used to answer 500, as if the server had failed.
- **Making a saved view the default through the API keeps your default for other record types.** It also no longer removes a default when the view does not exist.
