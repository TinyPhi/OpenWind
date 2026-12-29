## [Unreleased — the production check refuses demo packs without --demo]

### Fixed

- **The plain production check now refuses demo packs.** `check:prod-compose` fails on `DEMO_PACKS_DIR` or a
  mount at `/app/demo-packs` unless `--demo` is given, and `--demo` fails when that mount is writable.
