## [Unreleased — work items can carry a source reference (#1600, integration contract T3)]

### Added

- Every work item has columns for a reference back to the record it came from in another product: the source system, the record's id there, a link, and its version and revision. They are empty today and stay empty until a product creates work items through the integration contract, which comes in a later change.
- Each work item now records when it closed (`closed_at`). It is set when the work item reaches a final step and cleared if it leaves one, however the step changed, and it follows a step that is made final or no longer final.

### Changed

- A workflow holds at most one open work item for the same source record. A transition, a step edit or a state change that would reopen a second one returns `409 SOURCE_REF_OPEN` and changes nothing. Work items with no source reference are not affected.

### Upgrade notes

- Migration `0192` adds the columns, two triggers and a unique index on `entity_instances`. It backfills `closed_at` from `updated_at` for work items already in a final step. It takes strong locks on `entity_instances` until the run commits, so deploy at a quiet time.
