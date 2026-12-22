# 2026-12-22 — line-items column sensitivity, T1 (#1259)

- **Done (`packages/line-items`, no consumer yet):**
  - A column definition accepts an optional `sensitivity` (`public`, `internal`, `pii`, `financial`); anything else is refused with `BAD_SENSITIVITY`, naming the column (spec R1). A definition without the key is unchanged.
  - `redactedColumnKeys(config, fieldSensitivity)` in `src/sensitivity.ts` returns the keys whose cells must be redacted: every column (retired ones too) when the field is `pii` or `financial`; otherwise the columns tagged `pii` or `financial`, plus any computed column that uses a redacted column, directly or through other computed columns (R2). A column's own level never lowers the field's.
  - It takes any definition-shaped value and never throws: junk entries are skipped, a reference to a missing column is ignored, a cycle ends (the set only grows, one pass per column at most).
- **Tests:** 32 new (162 in the package). Unit cases for each rule above; a fuzz file over 3,000 seeded random definitions checking that the result contains every tagged column, is closed under compute references, contains nothing it cannot explain, is every column under a sensitive field, does not depend on column order, and only grows when a column is raised.
- **Negative controls:** with the compute rule removed, 7 tests fail; with a column's own level ignored, 13 fail.
- **Not in this PR, on purpose:** the audit diff (T2) and the partner read (T3), which decide what leaves the system and need `/security-review` first; the definition-edit audit of a level change (T4); the builder control (T5). Nothing calls `redactedColumnKeys` yet, so no behaviour changes for any tenant, and `LINE_ITEMS_FIELD_ENABLED` is still false.
- **Does not fail closed (for T2 and T3):** a value that is not a definition at all gives an empty set, meaning "redact nothing". The audit and partner-read callers must treat a stored definition they cannot parse as redacted as a whole, and test that. Written into the function's comment.
- **Next:** T2, with a security review before it merges.
