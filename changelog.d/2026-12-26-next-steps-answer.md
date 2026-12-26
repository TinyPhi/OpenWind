## [Unreleased — changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`]

### Added

- **A record now says what must happen next (#1582, ADR-033).** `GET /entities/:id/next-steps` lists the steps the caller's role can take from the record's current state, each marked `ready`, `needs_input` (with the fields or comment still needed) or `blocked` (with a stable reason code such as `CREATOR_RULE`). A caller who can take no step sees only the state and a generic "waiting on someone else" line, never step labels or role names. A step refused by the transition route now carries the same code in `meta.reason`.

### Changed

- **A required file or line-items field now counts as filled only when it really is (ADR-033 Decision 4).** A file field needs a clean file attached to this record (an unscanned file counts only on a stack that skips virus scanning); a line-items field needs at least one row. Before, any value passed the transition check, so a record could move on with a file that was still being scanned or later found infected. The vendor-approval demo script on a stack with scanning on now stops at the first step that needs a file until the scan finishes.
- **A file written into a field by an update now binds to the record (#1582, ADR-033 Decision 4).** `PATCH /entities/:id`, the bulk update and the bulk create bind the caller's own unbound uploads named in the record's file and files fields to the record, in the same transaction as the write (create does the same now), so a file uploaded without a record id can still fill a required file field. A step that needs a file will now refuse a record whose file is pending, quarantined, scan-failed, deleted or attached to another record; admins may see in-flight records refuse a step they could take before.
- **A required field with no field definition is now logged** (`a required field has no field definition; any value counts as filled`), because it nearly always means a typo in a workflow seed.
- **`skipAvScan` is now a required part of a transition request and of the next-steps caller**, so every caller of the engine says whether the stack skips scanning, and the type checker finds one that does not. The automation engine, the worker seeders and the demo script now pass it.
