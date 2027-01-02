## [Unreleased — phone numbers and query values stay out of logs and error reports (#1831)]

### Fixed

- **Phone numbers in error and log text are masked** in the logs and in reports to the error tracker, except for the last two
  digits. Only tracing did this before. IDs, dates and timestamps stay readable.
- **A failed database query no longer writes its values to the logs or the error tracker.** The SQL, the error code, the
  constraint name and the stack stay. The Postgres `detail` text is hidden, because it repeats the values.
- **Logs written before this update can still contain both.** If you keep them for long, check how long and who can read them.
