## [Unreleased — two concurrent applies of one solution pack version write one platform audit entry (#1526)]

### Fixed

- **A solution pack version is recorded once in the platform audit log, even when two applies of it run at the same time.** The applying run wrote its `pack.applied` entry after its transaction committed, and a second run waiting on the same pack could run its missing-entry repair in that gap, so both wrote one. The check and the write now share one transaction behind a lock on the tenant, pack and version, so whichever run gets there first writes the only entry. If the repair wins, the entry says so (`backfilled: true`) and names the stored owner.
