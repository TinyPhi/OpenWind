## [Unreleased — "false" in a list filter means false (#TBD)]

### Fixed

- **`includeRevoked=false` on `GET /api-keys` and `includeDeleted=false` on `GET /admin/schedule-rules` now leave those rows out.** The word "false" was read as true. A value other than `true` or `false`, such as `1`, is now refused with a 400.
