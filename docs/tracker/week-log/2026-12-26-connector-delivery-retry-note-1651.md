## 2026-12-26 — changelog note for the longer connector delivery retries (#1651)

**Session type:** Docs
**PR:** the one that closes #1651
**Branch:** `docs/PLAT-1651-queued-deliveries-note`

### Done

- #1635 raised the attempts from 11 to 12 without a changelog fragment. This adds one. It says that deliveries
  already queued at the upgrade keep the old 11 attempts, because BullMQ copies the queue's default options onto a
  job when the job is added.
- The note also says that nothing in OpenWind queues these deliveries yet (`enqueueConnectorDelivery` has no
  caller).
