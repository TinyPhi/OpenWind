## [Unreleased — canvas save refuses deleting an occupied step (#1661)]

### Fixed

- **Canvas save refuses deleting a step that still has work items.** Removing a step permanently while any work item (open, closed, or soft-deleted) is still in it now returns `409 WORKFLOW_STATE_IN_USE` with no changes written, matching the standalone state-delete route. Deleting and re-adding the same step name in one save continues to work, keeping migration 0192's `closed_at` trigger behavior intact.
