## [Unreleased — integration contract follow-ups (#1705 review G-1, G-2)]

### Fixed

- `POST /entities` and `POST /entities/bulk` no longer return `externalRef` and `sourceUrl` to non-admins, matching every other internal route.
  The sub-ticket routes strip them too, as a precaution.
- Claiming a source slug (inline service registration, `PATCH /api-keys/services/:id`, `transfer-slug`) now waits for any
  work item of that slug that is closing at the same time, so an item closed before the claim stays read-only to the new
  service (`403 SOURCE_TRANSFERRED_READ_ONLY`).
