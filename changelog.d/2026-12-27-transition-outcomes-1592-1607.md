## [Unreleased — transition outcomes and service-permitted review list (#1592, #1607)]

### Added

- Transitions may now declare one of five fixed outcomes (`approved`, `returned`, `rejected`, `cancelled`, `completed`, migration `0196`) via `POST/PATCH /workflows/:id/transitions`, returning a computed `deciding` boolean from one shared helper (`isTransitionDeciding`).
- Added `GET /workflows/service-permitted-transitions` (admin-only, tenant-scoped) listing every transition currently flagged `servicePermitted` and every transition whose flag was cleared when a deciding outcome was saved (with when and by whom).
- Saving a deciding outcome on an already-flagged transition automatically clears `servicePermitted` in the same save and audits both changes (`workflow.transition_outcome_updated` and `workflow.transition_service_permitted_updated`). Combined saves setting both a deciding outcome and `servicePermitted: true` are refused with `422 SERVICE_PERMITTED_DECIDING`.

### Upgrade notes

- Migration `0196` adds nullable `outcome`, `service_permitted_cleared_at`, and `service_permitted_cleared_by` to `workflow_transitions` and widens `admin_audit_log`'s `audit_log_action_check` (preserving `pack.owner_reassigned`, `data_register.entry_written`, `data_register.entry_retired`, and adding `workflow.transition_outcome_updated`; `SET LOCAL lock_timeout = '5s'`). Deploy at a quiet time.
