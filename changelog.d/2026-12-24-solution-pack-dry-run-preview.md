## [Unreleased — a solution-pack dry run previews its config SQL (#1497)]

### Changed

- **`demo:apply --dry-run` on a solution pack now runs `config/*.sql` and shows what it would change.** Each file runs exactly as a real apply runs it, with the sandbox and tenant guards, inside the apply transaction, which is then rolled back. The output lists, per file, the rows inserted, updated and deleted in each table, read from Postgres's own per-transaction counts. A file that fails is reported and nothing is written, not even `last_error`. The old "config/\*.sql changes are not previewed" note is gone. This is the preview ADR-022 Amendment 2 asks for before the first production apply.
- **The dry run refuses when the server's `track_counts` setting is off,** because Postgres then counts no row changes and the preview would wrongly show none. A dry run with refused edits now says the real apply would not run. See `docs/runbooks/solution-pack-dry-run.md`.
