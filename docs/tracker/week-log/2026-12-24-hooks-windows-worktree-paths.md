## 2026-12-24 — The commit gate finds a worktree from a Windows path

**Session type:** Code (developer tooling)
**Branch:** `fix/hooks-windows-worktree-paths`

The guardrail hooks run in the main checkout, so they read the Bash command to find the worktree it targets
(`targetDirFromCommand` in `.claude/hooks/lib/context.js`). On Windows two of the three ways to name a worktree
failed. The hook then checked a commit made in the worktree against the main checkout's state and blocked it. Only
`cd D:/path && git commit` worked.

### Done

- `git -C D:/path commit`: the `-C` pattern was lazy and stopped at the first word boundary, so it took `D` (and `/`
  on Linux and macOS: `git -C /abs/path` never worked anywhere). It now takes the whole path: a quoted span, or an
  unquoted run up to whitespace or a shell separator. `cd` uses the same rule, so `cd "a dir" &&` works too.
- `cd /d/path && git commit`: Node on win32 reads the Git Bash form `/d/path` as `D:\d\path`. The new
  `toNativePath` turns `/<letter>/rest` into `<LETTER>:/rest`, on win32 only. On Linux and macOS `/d` stays a
  directory.
- `scripts/test-claude-hooks.sh`: unit checks for `toNativePath` (win32, linux, darwin) and `targetDirFromCommand`
  (absolute and relative `-C`, quoted paths with spaces, chained `cd`, missing directories, and on Windows the Git
  Bash forms). For each of `cd D:/wt &&`, `cd /d/wt &&`, `git -C D:/wt` and `git -C /d/wt`, the commit gate must block
  with the worktree in its report, and a `SHIP_BYPASS` commit must be logged to the worktree's own
  `.claude/state/bypass.log`.
- `.claude/README.md` lists the path forms the worktree resolution accepts.

### Good to know

- On Windows, 17 checks in `scripts/test-claude-hooks.sh` fail the same way on `origin/main` (edit-gate, protected-paths
  and post-edit cases, and the older worktree cases that use the `/tmp` mount, which Node cannot see). They are not
  caused by this change, and CI runs on Linux.
- Not fixed here: the commit gate strips quoted spans before it looks for `git commit`, so `git -C "D:/a b" commit`
  becomes `git -C  commit`, `-C` takes `commit` as its path, and the gate does not fire.

### Verification

- `bash scripts/test-claude-hooks.sh` on Windows: every new check passes; the remaining 17 failures match a run on
  `origin/main` in a separate worktree.
