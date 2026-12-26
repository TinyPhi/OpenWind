## 2026-12-27 — the retention sweep also deletes outbox rows that only one poller handles

**Session type:** Bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-outbox-retention-single-poller`

### Done

- The sweep deleted an outbox row only when both delivery markers were set. Each poller marks only the event types it
  claims, so a comment, access or `entity.created` event never got the second marker and stayed forever. The spec
  gives delivered rows 90 days (`docs/specs/retention-classes.md`).
- A type that one poller claims now needs only that poller's marker. The two lists moved to
  `outbox-event-types.ts`, so the pollers and the sweep cannot drift apart.
- A row a poller still has to claim is never deleted.

### Kept on purpose

- `entity.due_date_overdue` and `entity.due_date_approaching`: the due date workers look for an old one before they
  write another, so deleting it could warn people twice after a restore.
- `workflow.sla_scheduled`: the SLA job compares its own row with newer ones (#1494), and an SLA can be longer than
  the window.
- `entity.due_date_scheduled` and `ticket.alert_scheduled`: the schedulers' own rows. Nothing found reads them once
  they are delivered, but no poller claims them, so they stay for now. The same goes for any unknown type.

### Good to know

- The first sweep after the upgrade deletes the backlog, in the usual batches.
- The third marker planned in `docs/specs/event-subscriptions.md` is added on top of this condition; the spec now says
  so.
