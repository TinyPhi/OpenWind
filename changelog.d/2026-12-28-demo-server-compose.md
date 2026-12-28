## [Unreleased — a hosted demo server can use demo packs]

### Added

- **A compose file for a demo server.** `docker-compose.demo.yml` mounts the demo packs on top of the production
  setup, and `check:prod-compose --demo` checks the result. Plain production still leaves the packs out.

### Fixed

- **`demo:apply --wipe` no longer takes resets off the queue.** While it ran, it could pick up a reset started from
  the dashboard and exit before finishing it.
