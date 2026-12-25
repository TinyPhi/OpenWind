## [Unreleased — changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`]

### Added

- **A record now says what must happen next (#1582, ADR-033).** `GET /entities/:id/next-steps` lists the steps the caller's role can take from the record's current state, each marked `ready`, `needs_input` (with the fields or comment still needed) or `blocked` (with a stable reason code such as `CREATOR_RULE`). A caller who can take no step sees only the state and a generic "waiting on someone else" line, never step labels or role names. A step refused by the transition route now carries the same code in `meta.reason`.

### Changed

- **A required file or line-items field now counts as filled only when it really is (ADR-033 Decision 4).** A file field needs a clean file attached to this record (an unscanned file counts only on a stack that skips virus scanning); a line-items field needs at least one row. Before, any value passed the transition check, so a record could move on with a file that was still being scanned or later found infected. The vendor-approval demo script on a stack with scanning on now stops at the first step that needs a file until the scan finishes.
