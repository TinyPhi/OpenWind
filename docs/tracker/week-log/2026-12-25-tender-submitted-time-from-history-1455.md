# 2026-12-25 — tender submitted time comes from the transition history (#1455, #1515)

**Track:** none (the tender module is held; this removes a false claim). **Decision:** owner, 2026-12-25: #1515 option A.

## Done

- Removed `submitted_at` and `submitted_by` from the tender seed, the list column and the detail layout. The
  seed comment, the README and `docs/specs/tender-management.md` now say the time and user are read from the
  transition history (`GET /entities/:id/transitions/history`).
- `module-seed-system-fields.test.ts` no longer allowlists the two fields, and now fails if a seed claims a
  `readOnly` field again, since nothing on the server writes one.
- New isolation test: the history records the real actor and the server's time, ignores a time or actor put in
  the request metadata, and does not leak across tenants.

## Not done

- #1515 stays open for the `readOnly` question itself (option B, enforcing it on the server), which the owner did not
  choose. The title and the done-when of #1515 are met by option A for the tender; the issue should be closed or
  retitled by the owner.
- Installed tenants keep the two empty fields (#673). The record page does not show submitted or started times yet.
