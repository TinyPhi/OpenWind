## [Unreleased — solution-pack re-applies no longer need Zitadel, and the pack SQL lint understands more quoting (#1526)]

### Changed

- **Re-applying the version a tenant already has no longer checks the owner in Zitadel.** It changes nothing, so the check now runs only when an apply would write. A re-apply that repairs a missing platform audit entry works while Zitadel is unreachable or after the owner lost the `admin` role. A new version still requires the role, and still refuses when the roles cannot be read.
- **The solution-pack SQL lint skips `E'...'` strings and double-quoted identifiers** when it counts parentheses inside `jsonb_build_object(...)`, so a backslash-escaped quote or a `)` in an identifier no longer hides an outbound `'type'` after it.
