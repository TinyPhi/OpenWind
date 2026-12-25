## [Unreleased — filter the audit log by service (#1576)]

### Fixed

- **`GET /admin/audit?actorType=service` works.** It was refused with a 400, so the log could not be filtered to service entries by actor type. The OpenAPI spec lists `service` too.
