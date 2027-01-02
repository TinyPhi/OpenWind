## [Unreleased — work-item events are numbered in commit order (#1604)]

### Added

- **Each work-item event gets its number when the change is saved (#1604).** Creating, assigning, unassigning, moving and
  breaching the SLA of a work item now record the item's next sequence number in the same transaction
  (`outbox_events.work_item_sequence`, migration 0203), so a system that receives these events can put them in the order
  they really happened. This runs for every tenant, also while event subscriptions are switched off. Nothing is sent by
  this change.
