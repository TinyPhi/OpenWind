## 2026-12-22 — a late WhatsApp summary is still sent (#1408)

**Session type:** Bug fix
**PR:** the one that closes #1408
**Branch:** `fix/PLAT-1408-whatsapp-late-summary`

Follow-up G-3 of the #1220 review. Part of #1228 (ADR-025).

### Done

- Each sweep looked only at the last 5 minutes of the clock, so a sweep that ran late skipped the
  summaries that were due, with no log. It now covers the time since the last sweep, which it keeps in
  Redis (`whatsapp-summary:covered-until`).
- The job's scheduled time alone would not be enough: BullMQ keeps one waiting job, so after a longer
  stop the sweeps in between never run.
- A retry covers the same time as its first attempt (`whatsapp-summary:range:<job id>`, 24 h), also
  when it runs in a later slot.
- Catch-up is limited to 6 hours, a constant. That is under the 24 h NMS remembers an idempotency key,
  which stops a second send. It holds for retries too. A late sweep logs a warning, and time beyond the limit logs an error.
- If a user's time passed more than once, only the latest summary is sent.
- A sweep that runs while outbound notifications are off uses up its time, so those summaries are not
  sent later. Turning WhatsApp off on the server clears the stored time.
- A stored time far in the future (a worker with a wrong clock) is ignored.

### Good to know

- The first sweep after the deploy has no stored time, so it looks at the last 5 minutes, as before.
- As before, a failure inside a sweep that has started is not caught up by later sweeps: when NMS, or
  one organisation's members or credentials, cannot be reached, there are the job's 3 attempts, and a
  database error for one organisation is only logged.
- A user who turns the summary on while the worker is down can get the one that was due in that time.

### Verification

- The new tests for late runs and retries failed before the fix, and all pass now.
- Not run locally: a real Redis, a live NMS, and the isolation tests (no database; CI runs them).
