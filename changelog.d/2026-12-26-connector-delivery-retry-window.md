## [Unreleased — connector deliveries are retried for the intended time (#1626)]

### Fixed

- **A failed connector delivery is retried for about 25.6 hours, not 12.8.** The queue made 11 attempts where the intended schedule needs 12. Nothing in OpenWind queues connector deliveries yet, so this matters only if your own code calls `enqueueConnectorDelivery`.

### Upgrade note

- **The new schedule applies to deliveries queued after the upgrade.** A delivery already queued keeps the old one: it is still dead-lettered after 11 attempts, about 12.8 hours. Seeing that in the first 13 hours or so after the upgrade does not mean the fix failed.
