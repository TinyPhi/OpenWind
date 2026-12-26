## [Unreleased — emptied fields are saved on admin forms]

### Fixed

- **Emptying an optional field on an existing service, team, notification policy or schedule rule is saved.** The save looked successful, but the old value stayed: a service kept its team, a policy stayed limited to one team or workflow, and a schedule rule kept its workflow.
- `PATCH` on `/admin/services`, `/admin/teams`, `/admin/notification-policies` and `/admin/schedule-rules` accepts `null` for these fields.
