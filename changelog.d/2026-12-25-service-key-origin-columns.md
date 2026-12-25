## [Unreleased — service keys can create tickets, sub-tickets and comments (#1558)]

### Fixed

- **A service API key can create a ticket, a sub-ticket or a comment through the third-party API.** Before this fix each of these calls returned a 500. A service key has no OIDC client, so the routes left the record's origin client empty while setting the other two origin columns, and the database refuses that. The service's own identity (`service:<id>`) is now stored as the origin client and the performer.
- **The "External · app · performer" tag on these records names the registered service.** It reads the service's current name for the record's own tenant, and shows "Unknown application" for a service it cannot find.

### Not in this change

- Records a service made before this fix do not exist: every such call failed, so there is nothing to backfill.
