# 2026-12-25 — docs-only fast path for merge commits (#1488)

**Track:** none (the delivery hooks). **Decision:** owner, 2026-12-25: rule A, judge a merge by what it brings in.

## Done

- `commit-gate.sh` no longer refuses the docs-only fast path just because a merge is in progress. A merge is judged
  like any commit, by `git diff HEAD`. During a merge that diff holds everything that comes in from the other parent
  as well as what was resolved, so a merge of `main` into a docs branch takes the fast path only when every file
  is on the path list, and one script, root file or spec from `main` sends it to the full gate.
- `scripts/test-claude-hooks.sh`: real merges in the throwaway worktree. Allowed: a merge that brings in only docs,
  and a merge whose only conflict is a resolved doc. Refused: a merge that also brings in a script, a root file or a
  spec, and a merge commit with `--amend`. The two allow cases fail on the old hook.
- `.claude/README.md` says so, and no longer says a merge always takes the full gate.

## Not done

- The two merges from #1488 judged by what they brought in: #1465 (7 docs files) would now take the fast path, and
  #1478 (docs plus `CLAUDE.md`, `package.json` and 5 files under `scripts/`) still takes the full gate. That is the
  owner's chosen trade-off; code that came in from `main` is checked here, not skipped.
- The other gaps in the hook (a quoted `git "commit"`, `sh -c`, eval, aliases, scripts) are unchanged and still listed in
  the README.
