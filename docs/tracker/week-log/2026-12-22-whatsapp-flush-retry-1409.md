## 2026-12-22 — WhatsApp alerts survive a longer outage (#1409)

**Session type:** Bug fix
**PR:** the one that closes #1409
**Branch:** `fix/PLAT-1409-whatsapp-flush-retry`

Follow-up G-4 of the #1220 review. Part of #1228 (ADR-025).

### Done

- The flush queue tried 5 times over 75 seconds, then the collected alerts expired unsent. It now
  makes 10 attempts: 5 s, doubling up to 15 minutes, about 36 minutes in all.
- `NmsError.retryAfterMs` was parsed but never used. The worker's backoff now waits that long when it
  is more than the usual wait, capped at 15 minutes. When several alerts fail in one attempt, the
  longest wait counts.
- The rules are in `apps/worker/src/whatsapp-flush-options.ts`, in the same way as
  `superset-erasure-options.ts`. They are constants, not new settings.
- The waits add up to 2 h 15 min at most. That is inside the 24 h the collected alerts live in Redis,
  and inside the 24 h NMS remembers an idempotency key, so a late retry finds its alerts and does not
  send one twice.

### Good to know

- After an outage, windows collected at different times may be retried close together, so
  `NOTIFY_WHATSAPP_SEND_GAP_SECONDS` is not guaranteed between them.
- `notify-whatsapp`, the job that collects the alerts, keeps its 5 attempts. The issue is about the
  flush queue, which is the one that calls NMS and Zitadel.
- Flush jobs already in Redis at deploy time keep the options they were added with.
- After a rollback, a job added by this version that fails cannot be rescheduled by the old worker,
  which does not know the `custom` backoff. `superset-erasure` has the same property.
- Within one attempt the other alerts are still sent after a 429, as before; `Retry-After` applies to
  the wait before the next attempt.

### Verification

- New tests for the wait, the attempts and the longest `Retry-After` failed on the old code.
- The installed BullMQ's own retry decision, called directly with these options, gives 5, 10, 20, 40,
  80, 160, 320, 640 and 900 s, then stops.
- Not run locally: a real Redis, a live NMS, and the isolation tests (no database; CI runs them).
