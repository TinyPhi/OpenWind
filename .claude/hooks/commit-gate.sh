#!/usr/bin/env bash
# commit-gate.sh — PreToolUse(Bash)
# Hard-blocks `git commit` unless ALL of these are fresh for this branch:
#   - everything is staged (`git diff HEAD` equals `git diff --staged`), so the review covers exactly what lands
#   - review.json        (diff_sha matches `git diff HEAD` — review covers the committed code)
#   - docs-updated.json  (diff_sha matches `git diff HEAD` — docs kept in sync, or an explicit skip reason)
#   - the human's `approve-ship` for this diff, unless OPENWIND_AUTOPASS=1
# Exit 2 = block.
#
# Docs-only fast path: a commit whose whole diff is Markdown under changelog.d/, docs/tracker/week-log/ or the
# general docs (not docs/specs/, docs/decisions/, docs/tracker/ or docs/reviews/) needs none of the above. CI and the
# PR review are the gate for prose. The command must be a bare `git commit` (see BARE_COMMIT below), and the path is
# refused when the commit amends, adds a symlink or an executable, when the index differs from the working tree, or
# when anything else is touched, so it cannot be used to carry code through. A merge commit is judged the same
# way: only when everything it brings in or resolves is on the list. It does not apply to .claude/, .github/,
# CLAUDE.md or any code or config. This hook is a guardrail against an agent's accidents (see .claude/README.md).
#
# Worktree-aware: this hook is spawned with cwd == the main checkout regardless of what
# the actual Bash command targets (the harness resets the session shell's cwd after every
# call, so it never reflects a `cd` embedded in an earlier command). If THIS command
# redirects git to another working tree via a leading `cd <dir> &&` or `git -C <dir>`,
# resolve repo root and branch from there instead — otherwise a commit made inside a
# worktree would be checked against the main checkout's (unrelated) state files.
REPO="$(git rev-parse --show-toplevel 2>/dev/null || echo "${CLAUDE_PROJECT_DIR:-$PWD}")"
export REPO
export LIBDIR="${CLAUDE_PROJECT_DIR:-$REPO}/.claude/hooks/lib"
exec node -e '
const fs = require("fs");
const ctx = require(process.env.LIBDIR + "/context.js");
const fallbackRepo = process.env.REPO;
let input = {};
try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch (e) {}
if ((input.tool_name || "") !== "Bash") process.exit(0);
const cmd = (input.tool_input && input.tool_input.command) || "";
// Match a real `git commit` INVOCATION: commit must be the subcommand (only global
// flags may sit between `git` and `commit`) - not any command that merely mentions both.
function gitSub(c, s) {
  const re = /\bgit\b((?:\s+(?:-C\s+\S+|-c\s+\S+|--[\w-]+(?:=\S+)?|-[A-Za-z]+))*)\s+([a-z][a-z-]*)/g;
  let m; while ((m = re.exec(c)) !== null) { if (m[2] === s) return true; } return false;
}
// Strip QUOTED SPANS (their content is data: messages, grep patterns, echo text) before detecting a
// real subcommand - so `grep "git commit"` / `echo "...git commit..."` are not treated as commits.
// Each span becomes one placeholder word, not a space: git -C and -c take the next word, so a word that
// vanished would let them swallow `commit` and hide it (`git -C "a b" commit`, #1492).
const noStr = cmd.replace(/"[^"]*"/g, "_Q_").replace(/\x27[^\x27]*\x27/g, "_Q_");
if (!gitSub(noStr, "commit")) process.exit(0);
if (/--help\b|\s-h\b|--version\b/.test(cmd)) process.exit(0);
const targetDir = ctx.targetDirFromCommand(cmd, fallbackRepo);
const repo = targetDir ? ctx.repoRootFromAnchor(targetDir, fallbackRepo) : fallbackRepo;
function ensureDir() { try { fs.mkdirSync(repo + "/.claude/state", { recursive: true }); } catch (e) {} }
if (process.env.SHIP_BYPASS === "1" || /(?:^|[;&|]|\s)SHIP_BYPASS=1\s+(?:[A-Za-z_]\w*=\S+\s+)*git\b/.test(cmd)) {
  ensureDir();
  try { fs.appendFileSync(repo + "/.claude/state/bypass.log", new Date().toISOString() + " commit-gate SHIP_BYPASS=1 " + cmd.slice(0, 200) + " (repo=" + repo + ")\n"); } catch (e) {}
  process.exit(0);
}
function sha(gitArgs) {
  return ctx.sha256(ctx.shBuf("git " + gitArgs, repo));
}
// Docs-only fast path (see the header). The gate runs BEFORE the command, so anything the same command
// does to the index is invisible here: refuse the fast path when it could change what gets committed.
// The command must be a commit and nothing else. Anything more in the same command (a second git command,
// sh -c or eval, an alias, a command substitution, a redirect) could change what is committed after this
// check runs, and quoted spans are exactly where such a thing hides. So the fast path takes only
// [cd <dir> &&] git [-C <dir>] commit followed by plain or quoted words: inside double quotes no dollar
// sign, backtick or backslash; no control operator, redirect, newline or environment assignment outside them.
const ARG = /(?:"[^"$`\\]*"|\x27[^\x27]*\x27|[^\s;&|<>(){}`$\\"\x27]+)/.source;
const SP = "[ \\t]+";
const BARE_COMMIT = new RegExp("^(?:cd" + SP + ARG + SP + "&&" + SP + ")?git(?:" + SP + "-C" + SP + ARG + ")?" + SP + "commit(?:" + SP + ARG + ")*[ \\t]*$");
// Prose the owner has put on the fast path. Specs, ADRs, the tracker and review findings keep the full gate.
const FAST_PATH_DOC = /^(?:changelog\.d\/.+\.md|docs\/tracker\/week-log\/.+\.md|docs\/(?!specs\/|decisions\/|tracker\/|reviews\/).+\.md)$/i;
function docsOnlyCommit() {
  if (!BARE_COMMIT.test(cmd.trim())) return false;
  // Git takes any unambiguous prefix of --amend, and a quoted spelling is not seen once quotes are stripped, so look at the raw text.
  if (/--am/.test(cmd)) return false;
  // A merge is judged like any other commit, by `git diff HEAD`. During a merge that diff holds everything the
  // merge brings in from the other parent as well as what was resolved, so one file from main that is not on the
  // list below sends the merge to the full gate (#1488).
  // What lands is the index, what the checks below read is the working tree: they must be the same, so
  // code staged earlier cannot ride along behind a doc edit.
  if (sha("diff HEAD") !== sha("diff --staged")) return false;
  // A symlink, a submodule or an executable named like a doc is not prose.
  if (ctx.sh("git diff HEAD --raw --no-renames", repo).split("\n").some((l) => /^:(?:120000|160000|100755) |^:\d{6} (?:120000|160000|100755) /.test(l))) return false;
  const files = ctx.sh("git diff HEAD --name-only --no-renames", repo).split("\n").filter(Boolean);
  if (files.length === 0 || !files.every((f) => FAST_PATH_DOC.test(f))) return false;
  return true;
}
if (docsOnlyCommit()) process.exit(0);
const branch = ctx.branchOf(repo);
const fails = [];
// Everything must be staged: the reviewed tree (diff HEAD) must equal the committed tree
// (diff --staged), so the review covers exactly what lands. Blocks partial/forgotten staging.
if (sha("diff HEAD") !== sha("diff --staged")) fails.push("unstaged changes present - stage or stash them so the review covers exactly what is committed");
// Review
const review = ctx.readJSON(ctx.statePath(repo, "review", branch));
if (!review) fails.push("no review record (run /review before committing)");
else if (review.diff_sha !== sha("diff HEAD")) fails.push("code changed since the last review; re-run /review against the final diff");
else if (review.dod_met !== true) fails.push("Definition-of-Done not affirmatively met (dod_met must be true): " + (review.dod_unmet || []).join(", "));
// Docs — every commit either touches docs or explicitly justifies why not, so docs
// never silently drift out of sync with the code landing alongside them.
const docs = ctx.readJSON(ctx.statePath(repo, "docs-updated", branch));
if (!docs) fails.push("no docs marker (run write-docs-marker.sh --touched, or --skip \"<reason>\", before committing)");
else if (docs.branch !== branch) fails.push("docs marker is for branch " + docs.branch);
else if (docs.diff_sha !== sha("diff HEAD")) fails.push("code changed since the docs marker was written; re-run write-docs-marker.sh against the final diff");
// Human pass-approval (the second checkpoint) - only the approval-gate (a human typing
// "approve-ship") writes pass-approved/<branch>.json - so the agent should not casually
// self-approve (best-effort guardrail, not a hard guarantee). Skipped only when
// the owner has graduated to auto-pass (OPENWIND_AUTOPASS=1).
if (process.env.OPENWIND_AUTOPASS !== "1") {
  const pa = ctx.readJSON(ctx.statePath(repo, "pass-approved", branch));
  if (!pa) fails.push("no human pass-approval - a human must type 'approve-ship' in chat (or the owner sets OPENWIND_AUTOPASS=1)");
  else if (pa.diff_sha !== sha("diff HEAD")) fails.push("code changed since the human approved the pass; ask for 'approve-ship' again");
}
if (fails.length === 0) process.exit(0);
process.stderr.write(
  "COMMIT GATE - blocked git commit on " + branch + " (repo: " + repo + ")\n- " + fails.join("\n- ") + "\n" +
  "Complete the pipeline: finish all edits -> stage every change -> /review, then write-review.sh -> write-docs-marker.sh -> commit.\n" +
  "A diff of only Markdown under changelog.d/, the week-log or general docs needs none of this (see .claude/README.md).\n" +
  "Bootstrap/hotfix bypass (logged): SHIP_BYPASS=1 git commit ...\n"
);
process.exit(2);
'
