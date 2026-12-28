## 2026-12-28 — four worker fixes: SLA breaches, reminders, rule notifications, old events (#1769)

**Session type:** Bug fix
**PR:** #1770
**Branch:** `fix/PLAT-1769-worker-lost-events`

### Done

- **SLA breach of an archived ticket.** The SLA job now skips an archived ticket and logs it, as both due date jobs do.
- **Edited reminder lost.** The old queued job was removed after the commit. A scheduler poll in between had its new job
  ignored (same id), and then the old job was removed too. It is now removed just before the commit.
- **Second notify action to the same person lost.** The action's position in the rule is now part of the notification id.
  The first action keeps its old id, and ids stay the same on every retry (#228).
- **Outbox rows kept forever.** The sweep waited for both delivery markers, but a type only one poller claims never gets
  the second. It now needs only the markers of the pollers that claim the type. Pollers and sweep share the lists in
  `outbox-event-types.ts`.

### Kept on purpose

- Due date overdue and approaching events and `workflow.sla_scheduled`: later jobs still read old rows of these types.
- `entity.due_date_scheduled`, `ticket.alert_scheduled` and unknown types: no poller claims them, so they stay for now.
- `notification.outbound_requested` (#1717) is swept: nothing reads it again once its job is queued. It already was,
  because it is written with the notification marker set.

### Good to know

- The first sweep after the upgrade deletes the backlog, in the usual batches.
- A ticket archived when its SLA runs out and restored later raises no breach for that stay. Starting the SLA again on
  restore is a product choice, left open.
- If the commit fails right after the reminder's old job was removed, the old reminder is lost. If Redis is down, a
  reminder edit now waits with its transaction open; before, it waited after the commit.
- If an admin reorders a rule's actions between two attempts of one event, a notification can repeat or be missed.
