## [Unreleased — erasure follow-ups (#1722, #1723)]

### Fixed

- Erasing a user no longer deadlocks with a pack being applied to the same tenant: erasure now takes the pack locks before its first write.
- The backfill for earlier erasures no longer writes the erased user's id into the audit log's details on every run.
- First pack applies and demo pack applies now take the same lock as erasure, so they cannot interleave with it (#1729).
