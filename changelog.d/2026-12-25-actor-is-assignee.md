## [Unreleased — a workflow transition can be limited to the person the record is assigned to (#1516)]

### Added

- **A new transition condition, `actor_is_assignee`.** A transition guarded by it can be taken only by the user the record is assigned to. Anyone else, an unassigned record and an unidentified actor are refused (`CONDITION_NOT_MET`), and the transition is not offered to them in the available list. It works like `actor_is_creator`: it fails closed, and the workflow save refuses it under `not`.

### Not in this change

- No admin shortcut. The role list and the conditions are both required, so an admin who is not the assignee gets in through a second transition between the same states with role `admin` and no assignee rule.
- Scoping the `agent` role to assigned records is a separate change (#1514, deferred).
