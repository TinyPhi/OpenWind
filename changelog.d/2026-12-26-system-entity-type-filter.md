## [Unreleased — system entity types are closed to tenant writes (#1678)]

### Fixed

- **A tenant's update or delete of a system entity type now answers not found in the engine itself (#1678).** Row-level security already blocked the change; the engine no longer relies on it alone.
