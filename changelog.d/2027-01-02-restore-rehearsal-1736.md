## [Unreleased — full restore rehearsal (#1736)]

### Added

- **Steps for rebuilding a lost server from a backup**, covering OpenBao, Zitadel, the database and uploaded files, rehearsed
  together on throwaway data: `docs/runbooks/upgrade-and-rollback.md`.

### Fixed

- **SLA, due-date and reminder timers were lost after a restore.** The runbook now queues them again. It also clears only
  the job queues instead of all of Redis. **If you restored a backup with the earlier steps, run the new step 8
  with the current time**, so that timers which already fired do not fire twice.
- **The documented Zitadel restore ended with errors**, so nobody could tell whether it was complete. It is replaced
  with one that was tested.
