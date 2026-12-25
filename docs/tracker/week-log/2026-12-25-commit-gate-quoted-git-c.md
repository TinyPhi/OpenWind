## 2026-12-25 — the commit gate sees a commit behind a quoted `git -C` path

**Session type:** Fix (#1492)
**PR:** the one that carries this file
**Branch:** `fix/PLAT-1492-commit-gate-quoted-git-c`

`git -C "a b" commit` was not gated. The hook strips quoted spans so that `grep "git commit"` is not read as a commit,
and it replaced each span with a space. `-C` then took `commit` as its path, so no subcommand was found. The same
happened for `git -c "user.name=A B" commit`.

### Done

- `commit-gate.sh`, `push-gate.sh` and `ship-cleanup.sh` all had that line. Each quoted span now becomes one
  placeholder word, so a quoted `-C` or `-c` argument still takes its place and `commit` or `push` stays the
  subcommand. Quoted text is still data: `grep "git -C x commit"` and `echo "git push"` are not gated.
- `scripts/test-claude-hooks.sh`: 10 new checks, all failing on the old hooks. The gate for a double-quoted and a
  single-quoted `-C` path, with and without spaces in the path, and for a quoted `-c` value. In a real worktree, a
  quoted `-C` commit is blocked against that worktree's state and a `SHIP_BYPASS` one is logged to its own
  `bypass.log`. The push gate blocks a commit and push together behind a quoted `-C` path. `ship-cleanup` clears the
  review after one. Result 156 passed, 0 failed.
- `.claude/README.md`: a paragraph on what the three hooks recognise and what they do not.

### Good to know

- The first draft of one new test passed on the old hook for the wrong reason: nested double quotes inside `$(…)`
  were split on their commas by macOS's bash 3.2, so the hook never saw the command. The existing tests avoid that
  form; the new ones follow them.
- Prose that spells out such a command in the body of a shell command (a heredoc that writes a doc, say) now reads as
  a commit too, as unquoted prose always did. Write the file with the editor's Write tool, which the gate does not see.
- Still not recognised, by design: a quoted subcommand (`git "commit"`), a long option whose value is a separate
  word (`git --git-dir <dir> commit`), and a commit run through `sh -c`, `eval`, an alias or a script. The README says so.
