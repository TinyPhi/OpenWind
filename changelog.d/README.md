# Changelog fragments

A pull request that changes something a user will notice adds **one file here**, not an entry in `CHANGELOG.md`.
Every PR used to add a section at the top of that one file, so each merge conflicted all the others still open.

## Add a fragment

Create `changelog.d/YYYY-MM-DD-short-slug.md` (today's date, lower case letters, digits and hyphens). Its content is
exactly the section you would have added to `CHANGELOG.md`: one `## [Unreleased — what changed (#PR)]` heading as the
first line, then the usual `### Added` / `### Changed` / `### Fixed` lists.

```markdown
## [Unreleased — a platform admin can reset a sandbox (#1261)]

### Added

- **Reset puts the demo pack back.** …
```

`pnpm changelog:check` validates every fragment. A test runs the same check, so a malformed fragment fails CI.

## Publish them

`pnpm changelog:build` puts the fragments into `CHANGELOG.md`, newest first, above the first existing section, and
deletes them. Cutting a release does this for you: `pnpm release:prepare` ([releasing](../docs/runbooks/releasing.md)). Run it
yourself any time you want `CHANGELOG.md` to show what is pending). Until
then, the pending changes are the files in this directory.

Do not edit `CHANGELOG.md` directly in a PR: that brings the conflicts back. The contribution guardrails print a
warning when a PR does.
