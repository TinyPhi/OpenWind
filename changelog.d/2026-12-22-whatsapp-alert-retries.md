## [Unreleased — WhatsApp alerts survive a longer outage (#1409)]

### Fixed

- **Collected WhatsApp alerts are no longer lost after about 75 seconds of outage.** If NMS or Zitadel cannot be reached, sending is retried for about 36 minutes. When NMS limits the rate and says how long to wait (`Retry-After`), the next try waits that long, up to 15 minutes. In-app and email alerts were never affected.
