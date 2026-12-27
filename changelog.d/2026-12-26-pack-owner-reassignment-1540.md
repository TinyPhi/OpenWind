## [Unreleased — changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`]

### Added

- **Solution pack owner reassignment (#1540).** Added `demo:stale-owners` and `demo:reassign-owner` CLI commands (plus `--dry-run`) to inspect and reassign live pack-managed `schedule_rules` (including matching `template.assignedTo` with atomic `row_hashes` updates for unmodified rows) when a pack owner is deactivated, locked, or erased. Records `pack.owner_reassigned` in both `admin_audit_log` and `platform_admin_audit_log` while keeping `tenant_pack_versions.applied_by` as history.

### Fixed

- **Solution pack platform audit metadata (#1540).** Added `ownerUserId` to normal `pack.applied` entries in `platform_admin_audit_log` for parity with backfilled entries and `admin_audit_log`.
