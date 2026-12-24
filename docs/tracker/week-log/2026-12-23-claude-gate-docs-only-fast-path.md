## 2026-12-23 — Delivery gate: a docs-only fast path, and the ship marker removed

**Session type:** DX
**PR:** the one that carries this file
**Branch:** `chore/dx-docs-only-fast-path`

The owner asked for less friction in the Claude Code delivery gate. In one session a docs-only merge commit
was blocked four times (missing ship marker, a stale review, `dod_met` not a boolean, a review needing a plan-lock),
and the bypass log holds 179 entries. The hooks are a seatbelt; CI, a required approval and code-owner review
are the gate (`.claude/README.md`), so two parts were cut that added friction without adding a check CI lacks.

### Done

- **Docs-only fast path:** a commit whose whole diff is Markdown under `changelog.d/`, `docs/tracker/week-log/` or the
  general docs needs no plan-lock, review, docs marker or `approve-ship`. It is refused when the command also changes
  the index, amends, runs during a merge, or touches any other file, and it does not cover specs, ADRs, the rest of
  `docs/tracker/`, `docs/reviews/`, images, `.claude/`, `.github/`, `CLAUDE.md`, scripts, code or config.
- **Ship marker removed:** the review is already bound to `git diff HEAD`, and the gate already requires everything
  staged, so the marker's staged-tree hash checked the same thing a second time. `approve-ship` now binds to the
  review of the current diff, `write-review.sh` records the HEAD it ran at, and `ship-cleanup` uses that to tell a
  commit landed. `write-ship-marker.sh` and every mention of it are gone.
- Tests in `scripts/test-claude-hooks.sh`: five block assertions and one allow assertion for the fast path, and the
  ship-cleanup and approve-ship tests moved from the marker to the review.

### Good to know

- Not changed: the plan-lock and review for code, `/security-review` on sensitive paths, `protected-paths`,
  `destructive-guard`, the push gate's commit-message check, and `OPENWIND_AUTOPASS` and `OPENWIND_PLAN_AUTOPASS`.
- Not done, as possible follow-ups: a fast path for a merge commit that only resolves a docs conflict (#1488), and a
  single `pnpm ship` wrapper that runs the checks and writes the remaining markers.
- Any PR touching `.claude/` needs a code-owner approval from someone other than its author.

### Review round 1 (PrabhuVijit, changes requested)

- M-1: the fast path read the working tree, so code staged earlier could ride along behind a reverted copy. It now
  also requires `git diff HEAD` to equal `git diff --staged`.
- M-2: a quoted or indirect `git add` (`sh -c`, `eval`, `-c alias.…`) was invisible to the check. The fast path now
  takes only a bare `git commit` (optionally after `cd <dir> &&` or with `-C <dir>`), so any chained command, command
  substitution or redirect sends the commit to the full gate.
- G-1: `ship-cleanup` treated a review with no `head_sha` as committed; it now keeps it. G-2: the allow-case runs in a
  throwaway worktree with this checkout's hooks, so a dirty tree cannot skip it. G-3: heredoc bodies are ignored when
  looking for a commit. S-1: the README says the path rule leans on `protected-paths` and CODEOWNERS. S-2: a `.png`
  over 512 KB is off the fast path.
- Cost: a commit message written as `-m "$(cat <<EOF …)"` leaves the fast path; use `-m "…"` or `-F file`.

### Review round 2 (owner decisions on PrabhuVijit's eight questions)

- Owner answers: the hook guards against an agent's accidents, not a determined bypass (README says so); the fast path
  is a trial, reviewed on 2027-01-24 against the commit-gate entries in `bypass.log`; scope is week-log,
  `changelog.d/` and general docs only; images leave the fast path; docs commit messages use `-m "…"` or `-F file`
  (now in `.claude/rules/git-conventions.md`); the ship marker stays dropped; docs-only merge commits are a
  follow-up (#1488); Vijit is the approver, because the PR is under the owner's account.
- M-3: heredoc handling is removed. A `<<X` inside a quoted string or after a `#` hid a real commit from the check,
  and both now exit 2 again, as on `main`. A real heredoc message takes the full gate.
- G-4: any spelling that starts `--am` leaves the fast path (`--amen`, a quoted `'--amend'`), tested on the raw command.
- S-3: the test script's header notes that other worktrees holding pending plan-locks cause the three environmental
  failures. S-4 needs no change: a relative `-C` already resolves against the last `cd`, as git does.

### Verification

- `bash scripts/test-claude-hooks.sh`: 118 passed, 3 failed locally. The same 3 (`dod_met` default, the `approve-plan`
  prompt stamp, `edit-gate` after approval) fail on the unmodified branch here, where other worktrees hold pending
  plan-locks; CI's clean checkout is the gate for them. The fast-path assertions all pass, including the per-path
  list (week-log, `changelog.d/` and general docs allowed; specs, ADRs, the tracker and reviews refused), the two
  hidden-heredoc commits and the three amend spellings.
