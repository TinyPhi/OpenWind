## 2026-12-26 — comment attachments and required file fields (#1655)

### Done

- `loadFillContext` ignores files that any comment on the record references, so `executeTransition` and the next-steps answer both treat them as unfilled. No schema change.
- Both comment routes refuse a file that a record field names (`409 FILE_IS_A_FIELD_VALUE`).
- Isolation tests for both rules.
