# `.claude/` — Agent guardrails for OpenWind

This directory configures **Claude Code** for this repo: rules, context docs, prompt scaffolds,
skills, and a set of **hooks that guide a disciplined delivery flow** (Plan → Code → Review → Docs → Ship).
This file is the single reference for the flow; `CLAUDE.md` and `rules/agent-behaviour.md` link here
rather than restating it.

> ### These are guardrails, not barricades
>
> The hooks make the disciplined path the easy default and catch **honest mistakes** early — fast
> local feedback before CI. They are **not a security boundary.** A determined agent can bypass them
> (write its own state files directly, write files via `Bash` instead of the Write tool, or run a
> wrapper script the per-command hooks don't see). They are deliberately best-effort.
>
> **The real enforcement lives outside these scripts, in GitHub:** `main`'s branch protection
> requires the CI checks (`CI complete`, `Claude hooks unit tests`, `Gate-equivalent PR checks`)
> and 1 approving review, dismisses stale approvals, and requires **code-owner review**. Any PR
> touching `.claude/`, `scripts/` or `.github/` therefore needs an approval from a
> `.github/CODEOWNERS` owner other than its author. Admins are not included in the protection, so an
> admin can still bypass it. Treat the hooks as a seatbelt and the PR review as the vault.

> **Not using Claude Code? This does not affect you.** Every hook here fires _only_ inside a Claude
> Code session. Plain `git`, the Husky `pre-commit`/`commit-msg` hooks, and GitHub Actions CI are
> untouched. Human PRs are gated by CI exactly as before. Nothing in this directory can block a
> contributor who does not run Claude Code.

## The delivery flow

Work moves through five stages; each is independently runnable and pausable. Each **nudges** you to
produce the previous stage's artifact before the next — a speed bump that makes the disciplined path
the default, not a hard wall (see "guardrails, not barricades" above):

```
 PLAN ─────────► CODE ─────────► REVIEW ─────────► DOCS ─────────► SHIP
 freeze+approve   all edits +     one /review at    docs/** or an   typecheck+lint+test+
 acceptance       tests first     the end (+        explicit skip   test:isolation,
 criteria         (no mid-review) /security-review) reason          commit, structured PR
      │                │                │                │                │
  plan.json       EDIT GATE        REVIEW GATE      (checked at      COMMIT GATE
  (approved)      needs approved   needs plan+code+  commit time)    needs review.json +
                  plan.json        tests → review.json               docs-updated.json (both
                                                                       matching diff)
```

The discipline lives **inside the existing skills** — `/spec-tasks` (or the `openwind-loop` pick
step) freezes the plan, `/review` + `/security-review` produce the review, `write-docs-marker.sh`
confirms docs kept pace, the loop's commit procedure ships. No new skill to learn.

### Docs-only fast path

A commit whose whole diff is Markdown under `changelog.d/`, `docs/tracker/week-log/` or the general docs
needs no plan-lock, review, docs marker or `approve-ship`: `commit-gate.sh` lets it through. Specs
(`docs/specs/`), ADRs (`docs/decisions/`), the rest of `docs/tracker/` and `docs/reviews/` keep the full gate, and
so do images. CI and the PR review are the gate for prose, and prettier, `pnpm check-adr-references` and
`pnpm pr:preflight` still apply. The fast path is refused unless the whole command is a bare `git commit`
(optionally after `cd <dir> &&` or with `-C <dir>`) with plain or quoted words after it: a chained command,
`sh -c`, `eval`, `-c alias.…`, a `$(…)` message or a redirect sends it to the full gate, because anything more
could change what lands after the check runs. It is also refused when the commit amends (any spelling of
`--amend`, quoted or abbreviated), adds a symlink or an executable, or when the index differs
from the working tree (code staged earlier cannot ride along). So write a docs commit message with `-m "…"` or
`-F file`, not a command substitution. It does not cover `.claude/`, `.github/`, `CLAUDE.md`, scripts, code or
config. It is not a bypass and writes nothing to `bypass.log`.

**What the hook is for.** It is a guardrail against an agent's accidents, not a security boundary. A command built
to get around it is out of scope: CI, code-owner review and the PR review are the gate for that. A later change to
a hook is judged against the same bar.

**Trial.** The fast path is on trial. Review it on 2027-01-24: compare the commit-gate entries in
`.claude/state/bypass.log` and the friction notes in the week-log with the month before, and keep the fast path only
if the bypasses fell.

The fast path trusts the path rule, not the content: a docs-only commit that edits an ADR is still stopped by
`protected-paths` on the edit, and CODEOWNERS plus the PR review cover what the hook cannot see. A merge commit
is judged by the same rule: during a merge the diff holds everything that comes in from the other parent, so a merge
of `main` into a docs branch takes the fast path only when every file it brings in or resolves is on the list. One
file from `main` that is not (a script, `CLAUDE.md`, a spec) sends it to the full gate (#1488).

**What `commit-gate`, `push-gate` and `ship-cleanup` recognise.** They find `git commit` or `git push` as the
subcommand, after any global flags: `-C <dir>`, `-c <k=v>` and `--<opt>=<v>`, whose argument may be quoted with
double or single quotes, with or without spaces (`git -C "a b" commit`, #1492). Text inside quotes is otherwise data,
so `grep "git commit"` and `echo "git push"` are not treated as a commit or a push. Not recognised, because the gate
is best-effort: a quoted subcommand (`git "commit"`), a long option whose value is a separate word
(`git --git-dir <dir> commit`), and a commit run through `sh -c`, `eval`, an alias, a script or a variable-built
command. A command built that way is out of scope (see the paragraph above).

### Docs stay in sync, commit by commit

Every commit either updates the relevant docs (`docs/**`, `CLAUDE.md`, `README.md`, or a
`.claude/**/*.md` rule/reference file) or explicitly records why this particular diff needs none —
there is no silent third option. Run `write-docs-marker.sh --touched` once doc changes are staged
alongside the code, or `write-docs-marker.sh --skip "<reason>"` for a change that genuinely has no
doc surface (e.g. a pure refactor with no behavior change). The commit gate checks the marker's
`diff_sha` against `git diff HEAD`, exactly like the review marker — editing anything afterward
invalidates it and it must be re-run.

### Two human checkpoints (a convention the hooks encourage)

The intent is that a human approves twice — `approve-plan` (unlock edits) and `approve-ship` (unlock
the commit) — via the `approval-gate` hook, which fires on _your_ chat message rather than agent
output. That makes **accidental** self-approval unlikely. It is **not** a hard guarantee: the approval
state is a plain file, so a determined agent can still write it. The approval that genuinely cannot be
faked is the **human review on the pull request**, which branch protection requires. Keep that as
the real gate.

Both keypresses can be graduated to standing trust by the owner: `OPENWIND_PLAN_AUTOPASS=1` skips
`approve-plan` and `OPENWIND_AUTOPASS=1` skips `approve-ship`. The plan-lock, review and docs marker
are all still required, so neither is logged as a bypass.

1. **Approve the freeze** (start) — the agent drafts `plan.json`; you type `approve-plan` in chat to
   unlock source edits. The agent's `write-plan.sh approve` is refused (it must ask you).
2. **Approve the pass** (end) — after the checks pass, you type `approve-ship`; the commit gate
   stays blocked until that approval matches the exact diff being committed.

## Hooks

| Hook                   | Event / matcher           | What it does                                                                                                                                                              | Block?      | Bypass (logged)                                        |
| ---------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------ |
| `edit-gate.sh`         | PreToolUse `Write\|Edit`  | no edits to `apps/`·`packages/`·`modules/` without an **approved** `plan.json`                                                                                            | hard        | `OPENWIND_GATE=off`                                    |
| `commit-gate.sh`       | PreToolUse `Bash`         | no `git commit` without everything staged, a review matching the diff, a docs marker matching the diff, **and** the human `approve-ship`; a docs-only diff is let through | hard        | `SHIP_BYPASS=1`                                        |
| `push-gate.sh`         | PreToolUse `Bash`         | no `git push` while an unpushed commit message fails commitlint (`scripts/pr-preflight.sh --quick`); a command that commits and pushes together is blocked too            | hard        | `SHIP_BYPASS=1`                                        |
| `ship-cleanup.sh`      | PostToolUse `Bash`        | deletes the review + docs marker + pass-approval + done-sentinel after a commit (one-shot)                                                                                | —           | —                                                      |
| `destructive-guard.sh` | PreToolUse `Bash`         | blocks `rm -rf` on risky paths, `DROP`/`TRUNCATE TABLE`, `--no-verify`, `push --force`                                                                                    | default     | subshell/wrapper (like all hooks)                      |
| `protected-paths.sh`   | PreToolUse `Write\|Edit`  | blocks edits on `main`/`develop` (the edited file's own worktree branch), `modules/*.ts`, ADRs, `.github/workflows/*`, `.env*`; files outside the repo are ungoverned     | hard        | `OPENWIND_OFFLIMITS=ack`, `OPENWIND_ALLOW_MODULE_TS=1` |
| `verify-stop.sh`       | Stop                      | only when a `claimed-done` sentinel exists: blocks a _false_ "done" if the pipeline did not finish (cheap check; does **not** re-run typecheck)                           | conditional | clear the sentinel                                     |
| `session-start.sh`     | SessionStart              | injects the rules into context each session                                                                                                                               | —           | —                                                      |
| `write-plan.sh`        | helper                    | drafts `plan.json` (Plan stage); approval is human-only via `approve-plan`                                                                                                | —           | —                                                      |
| `write-review.sh`      | helper                    | writes `review.json` after `/review` (enforces plan+diff+tests)                                                                                                           | —           | —                                                      |
| `write-docs-marker.sh` | helper                    | writes `docs-updated.json` (Docs stage) — `--touched` records doc files in the diff, `--skip "<reason>"` justifies none                                                   | —           | —                                                      |
| `post-edit.sh`         | PostToolUse `Write\|Edit` | ESLint (`--max-warnings=0`) on the edited `.ts`/`.tsx`, exit 2 on a finding; reminder to add isolation tests after a new migration `.sql`                                 | feedback    | —                                                      |
| `precompact-state.sh`  | PreCompact                | prints the branch's plan-lock approval and unmet acceptance criteria into the compaction summary so gate state survives compaction                                        | —           | —                                                      |

Plus `approval-gate.sh` (UserPromptSubmit) — the human-only approval path (`approve-plan` /
`approve-ship`) — and `mark-done.sh` — the helper the agent runs to assert completion (writes the
sentinel `verify-stop` checks). `post-edit.sh` replaces two inline hooks that read a
`CLAUDE_TOOL_INPUT_FILE_PATH` env var Claude Code does not set, so neither ever fired; it reads
`tool_input.file_path` from stdin like every other hook here. Hook input is stdin JSON, never env.

## Local tooling (personal, not committed)

These live in `~/.claude` or on your PATH, so they never change what other contributors run. Only
`playwright-cli` has a repo footprint (its skill in `.claude/skills/`). The vendor files are unchanged
except the `allowed-tools` line of `SKILL.md`, narrowed so `attach`, `run-code`, `upload` and `state-save`
are never pre-approved; after `playwright-cli install --skills`, re-apply that edit (the comment under the
frontmatter says how).

| Tool             | Install                                                                                                      | Use here                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `playwright-cli` | `npm install -g @playwright/cli@latest`, then `playwright-cli install --skills` (already in repo)            | Verify admin-ui changes in a real browser against `http://localhost:3001`. See `rules/design-tooling.md`.                   |
| Headroom         | `/plugin marketplace add Abhi902/headroom-plugin`, `/plugin install headroom-usage-indicator@headroom-tools` | Compresses big file reads and logs. Optional: `/headroom-usage-indicator:doctor` bootstraps a Python engine (your consent). |
| unslop           | `npx skills add theclaymethod/unslop -g -a claude-code`                                                      | `/unslop cleanup` on prose for docs and PR bodies. Explicit invocation only; never on code, ADRs or quoted text.            |
| Hallmark         | `npx skills add nutlope/hallmark -g`                                                                         | Standalone pages only (marketing site, throwaway prototypes). Not for `apps/admin-ui` or `packages/ui`.                     |
| Astryx           | `/plugin marketplace add hex2null/astryx`, `/plugin install astryx@astryx-skills`                            | Only in a project that depends on `@astryxdesign/*`. Not for this repo's UI.                                                |

Trust notes, because each of these runs with your permissions:

- **Headroom's plugin is a single maintainer's, and it hooks every `Read` and `Bash` call.** Its gate
  only rewrites a bare `cat <file>` of a large json/log/csv into a compressed view (once per file per
  session), and it never touches `typecheck`, `lint`, `test` or `git` output. If a compressed view
  ever hides a failing line, read the raw file and turn the plugin off. It does not replace the
  exit-condition commands, whose output you must always see in full.
- **A project `statusLine` in `.claude/settings.json` would override your personal one**, which is where
  Headroom's badge lives. Keep `statusLine` out of the committed settings.
- **Sandbox is not enabled in the committed settings.** The stack needs Docker, `gh` and `pnpm` network
  access, and a broken allowlist would block every contributor. Enable it per machine in
  `settings.local.json` once you have tested the exclusions.
- Pin or review a plugin before installing it, and re-read it after an update. `.claude/` changes
  need code-owner review for the same reason.

## State (`.claude/state/`, gitignored)

Keyed by branch, never committed: `plan/<branch-slug>.json`, `review/<branch-slug>.json`,
`docs-updated/<branch-slug>.json`, `pass-approved/<branch-slug>.json`,
`claimed-done/<branch-slug>` (plus a shared `bypass.log`). Because `plan/` is gitignored, the
commit step copies its acceptance criteria into the **PR body** so human reviewers see the frozen
contract.

Keying by branch means switching branches in the same working directory no longer clobbers
another branch's plan/review/ship state — each branch gets its own file. `.claude/hooks/lib/context.js`
centralizes the path logic (`statePath(repo, kind, branch)`) so every hook agrees on where a given
branch's state lives.

`PROGRESS.md` / `BLOCKERS.md` (written by the loop) are gitignored too.

## Bypasses

Every bypass env is honored and **logged to `.claude/state/bypass.log`** with timestamp + branch.
They exist for genuine cases (bootstrapping this system, hotfixes, human-directed ADR edits) — not
routine use. See `references/definition-of-done.md` for the completion contract the gates enforce.

**`bash run.sh` (subshell invoke):** commit-gate parses the Bash tool's command string — it cannot
inspect what a shell script calls. A script containing `git commit` bypasses commit-gate silently.
Mitigated by edit-gate (blocks edits without a plan), Husky pre-commit (still fires inside the
subshell's git process), and the SHIP_BYPASS audit log, but worth knowing.

## Known limitations

**Worktrees are supported, not just tolerated.** State is keyed by branch, and `edit-gate`,
`protected-paths`, `commit-gate`, `ship-cleanup`, `approval-gate`, and `verify-stop` all resolve the repo/worktree a
given tool call actually targets — from the file path for `Write`/`Edit`, from an explicit
`cd <dir> &&` / `git -C <dir>` in a `Bash` command (quoted or not; on Windows `D:/dir`, `D:\dir`
and the Git Bash form `/d/dir` all work), or (for the two hooks with no such anchor,
`approval-gate` and `verify-stop`) by scanning the main checkout plus every `git worktree` for the
one location with a matching pending item. This means running parallel branches across separate
worktrees from the same Claude Code session works correctly. If a scan finds **more than one**
matching pending plan/marker across locations, the hook reports the ambiguity (branch + path for
each) instead of guessing. Name the branch in the directive to pick one, e.g.
`approve-plan fix/PLAT-123-foo` or `approve-ship fix/PLAT-123-foo`. The word after the directive
counts as a branch only if it contains a `/` or exactly matches a pending branch, and a name that
matches nothing approves nothing.

**State files are still not locked.** `.claude/state/` has no file locking. Two concurrent
sessions on the _same_ branch in the _same_ worktree share that branch's `plan/`, `review/`,
and `pass-approved/` files. The failure modes are conservative (one session's stale
review blocks the other) — use separate worktrees per concurrent branch (see git-conventions.md)
to avoid this entirely, which the fixes above now make load-bearing rather than best-effort.

**`pass-approved/<branch>.json` is not snapshotted by the review.** The commit-gate checks
pass-approval at commit time, independently of when the review was written. If that file is
cleared between review-write and commit (e.g., `ship-cleanup.sh` fires on an unrelated failed
commit), the human needs to type `approve-ship` again. The conservative failure mode is correct —
this note is here so it doesn't surprise you.
