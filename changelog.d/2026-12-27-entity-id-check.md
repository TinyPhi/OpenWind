## [Unreleased — a malformed record id is refused as a bad request (#TBD)]

### Fixed

- **A malformed id in an `/entities/…` address now answers 400 and names the wrong part.** It used to answer 500, as if the server had failed.
