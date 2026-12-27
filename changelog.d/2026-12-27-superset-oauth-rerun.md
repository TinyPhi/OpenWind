## [Unreleased — `pnpm setup:superset-oauth` can be run twice]

### Fixed

- **A second run of `pnpm setup:superset-oauth` stopped with an error when nothing had changed.** It now says the app is already up to date and prints the client id.
