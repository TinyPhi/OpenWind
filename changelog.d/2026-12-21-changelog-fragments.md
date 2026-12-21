## [Unreleased — changelog entries are files in `changelog.d/`, so pull requests stop conflicting on `CHANGELOG.md`]

### Changed

- **A pull request adds one file to `changelog.d/` instead of editing `CHANGELOG.md`.** Every PR used to add a section at the top of the same file, so each merge conflicted every other open PR and each push dismissed an approval. The fragment holds exactly the section the PR would have added. `pnpm changelog:check` validates fragments (a test runs it in CI) and `pnpm changelog:build` puts them into `CHANGELOG.md`, newest first, and deletes them. See `changelog.d/README.md`.
- **The contribution guardrails warn when a PR edits `CHANGELOG.md` directly.** It is a warning, not a failure, while open PRs move over.
