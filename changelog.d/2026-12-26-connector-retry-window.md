## [Unreleased — changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`]

### Fixed

- **Connector deliveries now retry for about 25.6 hours, not 12.8 (#1626).** The outbound queue was sized for 25.6 hours but counted 11 waits for 11 attempts; 11 attempts have 10 waits, so an endpoint that was down for more than about 13 hours lost deliveries to the dead-letter table. It now makes 12 attempts. An endpoint that stays down longer than about 25.6 hours still dead-letters.
