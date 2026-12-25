## [Unreleased — the registered-services routes refuse a malformed id with 400 (#1532)]

### Fixed

- **A malformed `:id` on `PATCH /api-keys/services/:id` or `POST /api-keys/services/:id/transfer-slug` gets `400
VALIDATION_ERROR`.** It used to reach Postgres as a uuid cast and fail with a `500`. The id is now checked before
  any database query. Nothing leaked either way.
