## 2026-12-27 — hide members' details from plain users (#1687)

### Done

- Tenant setting `member_details_visible` (migration 0193), on by default, admin-only, audited.
- When off, a caller without `agent` or `admin` gets names and ids only from `/users` and `/org-directory`; a name that is an address is replaced. The Users page and its menu entry are hidden from them.

### After review

- The org directory answer is built from the fields that may be shown.
- Record history and a record's origin no longer show an address or login address as a name.
- The security review found three more places (record events, my tickets and sub-records, org dashboards); all fixed.
- The admin guide says when to turn the setting off.

### Not covered

- Names that are not addresses still show in history and comments.
- Notification text uses the stored display name, which can be an address. Comment text and record fields are
  shown as written.
