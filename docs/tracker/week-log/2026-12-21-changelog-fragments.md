# 2026-12-21 — changelog entries become fragments in `changelog.d/`

- **Why:** every PR added a section at the top of `CHANGELOG.md`, so each squash-merge conflicted every other open PR, and each conflict resolution was a push that dismissed an approval. The 2026-12 merge wave resolved this by hand on six PRs.
- **`changelog.d/`:** a PR adds `YYYY-MM-DD-slug.md` holding exactly the section it would have added. `changelog.d/README.md` explains the rule and the commands. Existing `CHANGELOG.md` sections are untouched.
- **`scripts/lib/changelog-fragments.ts`** (`fragmentProblems`, `sortFragments`, `assemble`) and the CLI `scripts/changelog-fragments.ts`: `pnpm changelog:check` validates, `pnpm changelog:build` puts the fragments above the first existing section, newest first, and deletes them.
- **Enforcement without a workflow edit:** `changelog-fragments.test.ts` also validates the real `changelog.d/` directory, and `test:scripts` runs in CI once #1405 merges, so a malformed fragment fails CI.
- **Guardrails:** `check-contribution-guardrails.sh` prints a warning (not a failure) when a PR edits `CHANGELOG.md` directly.
- **Docs:** the definition of done, the PR checklist and the two developer tutorials now say "changelog fragment". The commands are in `CLAUDE.md`.
- **Not done:** release tooling that calls `changelog:build` (nothing cuts releases yet); promoting the guardrail warning to a failure once open PRs have moved over.
