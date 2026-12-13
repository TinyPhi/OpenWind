# 2026-12-13 — per-column sensitivity for line-items tables, drafted (#1259)

The owner chose option B on 2026-12-13: a column of a line-items table may carry its own sensitivity, so the audit and partner reads redact only the sensitive cells.

- **Written:** `docs/specs/line-items-column-sensitivity.md`, with the proposed ADR-026 Amendment 1 (Decisions A1 to A4) in the format of the existing amendments, for the owner to paste into the ADR. The ADR file was not touched.
- **Checked against the code first:** sensitivity (`public`, `internal`, `pii`, `financial`) is a per-field setting that drives the audit and transition-metadata redaction (`redactMetadata`, top-level keys only: a nested value is replaced as a unit), the third-party read redaction, and the entity export for users without the PII role. Superset was not confirmed as a consumer: the analytics role has no grant on `fields` (ADR-026 Decision 10), so the spec does not claim it. I had said it did in chat; that was wrong and is corrected.
- **Design points worth a second look:** a column can never weaken its table's level; a computed column inherits the sensitivity of the columns it references (otherwise a computed line total would reveal a redacted price); totals of a redacted column stay visible, as Decision 8 already keeps them for a tagged table (Q1, the owner to confirm); a column's level can change after data exists and is audited, without rewriting entries already written.
- **No code, no migration.** Tasks T1 to T5 start when the owner accepts the amendment. `/security-review` is a gate before the audit and partner-read changes merge.
- **Follow-up:** the #1338 line about defaulting a table with any text column to `pii` is replaced by a pointer to this spec.
