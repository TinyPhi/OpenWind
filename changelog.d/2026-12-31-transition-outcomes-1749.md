## [Unreleased — transition outcomes follow-ups (#1749)]

### Added

- Workflow editor and canvas save (`PUT /workflows/:id/canvas`) now display and edit transition `outcome` (`approved`, `returned`, `rejected`, `cancelled`, `completed`, or none) across all 11 locales, enforce R6 combined-save (`422 SERVICE_PERMITTED_DECIDING`) and auto-clear rules, and audit outcome changes.
- `POST /entities/bulk/state` (`bulkSetState`) now classifies state changes via `classifyStateChangeByTransitions` (R5), recording `outcome` and `deciding` on `workflow_events.metadata` and `outcome` on `workflow.transitioned` outbox events.
- Clearing `servicePermitted` on a deciding outcome (via transition update or canvas save) now notifies active service keys in the tenant holding `entity:ticket:transition`: the key's creator if still an admin, or the tenant's current admins when the creator is no longer an admin (`Q-8`) or when `created_by` is null (`Q-9`).
