## 2026-12-27 — hide members' details from plain users (#1687)

### Done

- Tenant setting `member_details_visible` (migration 0193), on by default, admin-only, audited.
- When off, a caller without `agent` or `admin` gets names and ids only from `/users` and `/org-directory`; a name that is an address is replaced. The Users page and its menu entry are hidden from them.

### Not covered

- Other places that already show a person's name (record history, comments) keep showing names.
