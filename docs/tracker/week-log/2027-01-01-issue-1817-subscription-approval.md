# 2027-01-01: event subscription approval cannot be bypassed (#1817)

- A service `PUT` that needs a new approval now clears `approved_by` and `approved_at`. Before, disable then enable
  made a URL live that no admin had approved.
- Whether a `PUT` adds personal data is now decided by event type, as spec R3 says. Comparing categories let
  `work_item.created` widen to `work_item.assigned` (assignee emails) without approval. Found while writing the tests.
- Approve requires `expectedUpdatedAt`. Approve, enable, the admin update and the service `PUT` lock the row, so a
  change made at the same moment is neither approved nor overwritten.
- No data fix for existing rows: the tables arrived the same day in #1809 and `EVENT_SUBSCRIPTIONS_ENABLED` is off.
- The new tests run against real Postgres. Those for the cleared approval, the added event type and the three
  same-moment changes failed before the fix.
