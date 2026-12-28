## [Unreleased] — Readiness check

### Added

- A readiness check, `GET /ready`, that answers 503 when the database or Redis cannot be reached. `GET /health` is unchanged.
