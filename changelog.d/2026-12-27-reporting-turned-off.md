## [Unreleased — the reporting page says when reporting is turned off (#1685)]

### Fixed

- **An install without Superset no longer shows a broken Reporting page (#1684).** With `SUPERSET_DEPLOYMENT=off` and no Superset reachable, `GET /superset/guest-token` answers 409 `REPORTING_DISABLED` instead of 502, and the page says that reporting is turned off, with no error toast and no "Try again" button. When Superset should be running but cannot be reached, nothing changes.
