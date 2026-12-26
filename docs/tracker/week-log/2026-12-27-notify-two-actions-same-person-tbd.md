## 2026-12-27 — two notify actions to the same person in one rule both arrive

**Session type:** Bug fix
**PR:** to be raised (issue to be filed)
**Branch:** `fix/PLAT-TBD-notify-two-actions-same-person`

### Done

- The id of a rule's notification was made from the tenant, the rule, the event and the recipient. Two notify actions
  to the same person got the same id, so only the first was saved. The action's position in the rule is now part of
  the id.
- The first action of a rule keeps the id it had, so an event retried across the upgrade does not notify twice for
  that action. Ids stay the same on every retry of an event (#228).

### Good to know

- If an admin reorders a rule's actions between two attempts of one event, a notification can repeat or be missed for
  that event.
- #1666 changes the outbound part of the same file; the two changes do not overlap.
