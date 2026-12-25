## [Unreleased — the api-keys routes refuse a malformed key id with 400 (#1538)]

### Fixed

- **A malformed `:id` on `PATCH /api-keys/:id`, `DELETE /api-keys/:id`, `POST /api-keys/:id/rotate` or
  `POST /api-keys/:id/emergency-rotate` gets `400 VALIDATION_ERROR`.** It used to reach Postgres as a uuid cast and
  fail with a `500`. The id is now checked before any database query. Nothing leaked either way.
