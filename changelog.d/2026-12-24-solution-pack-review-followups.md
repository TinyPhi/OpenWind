## [Unreleased — solution-pack re-applies no longer need Zitadel, and the pack SQL lint understands more quoting (#1526)]

### Changed

- **Re-applying the version a tenant already has no longer checks the owner in Zitadel.** It changes nothing, so the check now runs only when an apply would write. A re-apply that repairs a missing platform audit entry works while Zitadel is unreachable or after the owner lost the `admin` role. A new version still requires the role, and still refuses when the roles cannot be read.
- **The solution-pack SQL lint skips `E'...'` strings and double-quoted identifiers** when it counts parentheses inside `jsonb_build_object(...)`, so a backslash-escaped quote or a `)` in an identifier no longer hides an outbound `'type'` after it.
- **Pack config SQL may not take a session-level advisory lock or call `pg_sleep`.** A session lock outlives the apply's rollback on a pooled connection and can hang a later apply; `pg_advisory_xact_lock` is still allowed. The lint also catches `'type', E'webhook'` and no longer misreads an identifier ending in `e` before a quote.
- **A backfilled `pack.applied` platform audit entry names the owner who applied the version and who repaired it** (`ownerUserId`, read from the stored version row, not the re-run's `--owner`; `backfilledBy`).
