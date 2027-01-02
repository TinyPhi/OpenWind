## [Unreleased — release versions (#1737)]

### Added

- **Production images carry a version.** Run `source scripts/release-env.sh` before building or starting production.
  Images are then named after the release, such as `openwind-api:v0.1.0`, and earlier versions stay on the server.
  Platform admins see the running version on their dashboard, and the API and worker log it when they start.
- **`pnpm release:prepare <version>`** starts a release by putting everything unreleased under one version heading.

### Changed

- **Existing production servers:** the first start after this change rebuilds the images under their new names. Without
  the script they are named `unversioned`, and the API logs a warning.
