## [Unreleased — a late WhatsApp summary is still sent (#1408)]

### Fixed

- **A WhatsApp ticket summary is no longer lost when the worker is down or busy at its time.** The next sweep sends it, once, up to 6 hours late. Before, a deploy at Monday 10:00 could lose the week's summary for everyone on the default schedule. If a user's time passed more than once meanwhile, only the latest summary is sent.
