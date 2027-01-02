## [Unreleased — upgrade and rollback runbook (#1737)]

### Added

- **A runbook for upgrading a server, going back to the previous version and restoring a backup**, rehearsed on throwaway
  data: `docs/runbooks/upgrade-and-rollback.md`.

### Fixed

- **The documented restore command produced a database the application cannot use**, because its flags drop all
  permissions. The guide now says the command only checks a backup, and the runbook has the full restore. **If you wrote
  your own restore steps from the old text, replace them.**
