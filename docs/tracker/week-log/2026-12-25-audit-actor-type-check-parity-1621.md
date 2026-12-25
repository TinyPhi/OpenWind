## 2026-12-25 — test that the audit actor types match the database CHECK (#1621)

**Session type:** Test
**PR:** the one that closes #1621
**Branch:** `fix/PLAT-1621-actor-type-check-parity`

### Done

- `audit_log_actor_type_check` holds its own copy of the list in `ALL_AUDIT_ACTOR_TYPES`. A new isolation test
  reads the CHECK from Postgres and compares the two, so adding or removing a type on one side only now fails.
