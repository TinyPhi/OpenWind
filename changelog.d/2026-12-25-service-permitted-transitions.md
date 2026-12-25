## [Unreleased — a workflow says which transitions a service may make (#1505, integration contract T20)]

### Added

- **"Services may make this transition".** Each workflow transition has a new switch, off by default. A registered service (a service API key) can move a work item only along transitions that have it on; any other transition returns `403 TRANSITION_FORBIDDEN`. People, including people acting through a partner key, are not affected.
- The switch is in the transition add and edit dialogs of the workflow editor, and in the API as `servicePermitted` on transition create, transition update and the canvas save. Turning it on or off is recorded in the audit log as `workflow.transition_service_permitted_updated`, and it shows in the workflow's audit history.
- A transition into a final step can never be marked: the save returns `422 SERVICE_PERMITTED_TERMINAL` and names the transitions. The same check runs when a step is made final, or added as a final step, while a marked transition leads into it. A service is also refused at run time on any transition into a final step, however the workflow was edited.

### Changed

- Service keys may now hold `entity:ticket:transition`. Minting, rotating and emergency rotating such a key no longer return `422 SERVICE_VERB_NOT_YET_AVAILABLE`, and the third-party transitions route no longer refuses every service caller.
- Module packs cannot set the switch: the pack lint refuses any pack SQL that names `service_permitted`, so every pack transition starts off.

### Upgrade notes

- Migration `0191` adds `workflow_transitions.service_permitted` (false for every existing transition) and widens the audit action check.
