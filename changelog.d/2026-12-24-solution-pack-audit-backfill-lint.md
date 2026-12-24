## [Unreleased — solution-pack backfilled audit entries are marked, and the SQL lint skips quoted text and comments (#1499)]

### Changed

- **A backfilled `pack.applied` platform audit entry carries `backfilled: true`.** When a re-apply finds the pack already applied but its platform audit entry missing, it writes the entry with this flag, so a reader can tell it from the entry a normal apply writes.
- **The solution-pack SQL lint no longer loses track inside quoted text or comments.** The check for undeclared outbound actions in `jsonb_build_object(...)` now skips dollar-quoted strings (`$$...$$`, `$tag$...$tag$`), line comments and nested block comments when it counts parentheses. A parenthesis in one of them no longer ends the call early and hides an outbound `'type'` after it.
