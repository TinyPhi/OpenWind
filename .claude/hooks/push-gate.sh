#!/usr/bin/env bash
# push-gate.sh — PreToolUse(Bash)
# Blocks a real `git push` when an unpushed commit message fails commitlint. A published commit cannot
# be reworded without a force-push (denied), so the message has to be right BEFORE the first push.
# Runs scripts/pr-preflight.sh --quick in the repo the push targets. Exit 2 = block.
#
# Why a hook and not husky: core.hooksPath is `.husky/_`, a generated directory a new worktree does not
# have, so git's own commit-msg hook never runs there.
#
# Worktree-aware like commit-gate.sh: a leading `cd <dir> &&` or `git -C <dir>` selects the repo.
# Ignored: --delete / -d, --dry-run / -n, --help (read from the git push part of the command only), and
# `git push` inside a quoted string. A command that both commits and pushes is blocked: the new message cannot be
# checked before the push, so commit first and push in a separate command.
# Bypass (logged to .claude/state/bypass.log): SHIP_BYPASS=1 git push ...
REPO="$(git rev-parse --show-toplevel 2>/dev/null || echo "${CLAUDE_PROJECT_DIR:-$PWD}")"
export REPO
export LIBDIR="${CLAUDE_PROJECT_DIR:-$REPO}/.claude/hooks/lib"
exec node -e '
const fs = require("fs");
const cp = require("child_process");
const ctx = require(process.env.LIBDIR + "/context.js");
const fallbackRepo = process.env.REPO;
let input = {};
try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch (e) {}
if ((input.tool_name || "") !== "Bash") process.exit(0);
const cmd = (input.tool_input && input.tool_input.command) || "";
function gitSub(c, s) {
  const re = /\bgit\b((?:\s+(?:-C\s+\S+|-c\s+\S+|--[\w-]+(?:=\S+)?|-[A-Za-z]+))*)\s+([a-z][a-z-]*)/g;
  let m; while ((m = re.exec(c)) !== null) { if (m[2] === s) return true; } return false;
}
// A placeholder word, not a space, so a quoted -C or -c argument still takes its place (see commit-gate.sh, #1492).
const noStr = cmd.replace(/"[^"]*"/g, "_Q_").replace(/\x27[^\x27]*\x27/g, "_Q_");
// Judge each command of a chain on its own: a -n or -d that belongs to `tail -n 5` or `ls -d` is not a push flag.
const segs = noStr.split(/&&|\|\||[;|\n]/);
const pushSegs = segs.filter((sg) => gitSub(sg, "push"));
if (pushSegs.length === 0) process.exit(0);
if (pushSegs.every((sg) => /(?:^|\s)(--delete|-d|--dry-run|-n|--help|-h)(?:\s|$)/.test(sg))) process.exit(0);
const targetDir = ctx.targetDirFromCommand(cmd, fallbackRepo);
const repo = targetDir ? ctx.repoRootFromAnchor(targetDir, fallbackRepo) : fallbackRepo;
if (process.env.SHIP_BYPASS === "1" || /(?:^|[;&|]|\s)SHIP_BYPASS=1\s+(?:[A-Za-z_]\w*=\S+\s+)*git\b/.test(cmd)) {
  try { fs.mkdirSync(repo + "/.claude/state", { recursive: true }); fs.appendFileSync(repo + "/.claude/state/bypass.log", new Date().toISOString() + " push-gate SHIP_BYPASS=1 " + cmd.slice(0, 200) + " (repo=" + repo + ")\n"); } catch (e) {}
  process.exit(0);
}
if (segs.some((sg) => gitSub(sg, "commit"))) {
  process.stderr.write("PUSH GATE - blocked: this command commits and pushes together, so the new commit message cannot be checked before the push.\n" +
    "Run git commit first, then git push in a separate command.\n" +
    "Bypass (logged): SHIP_BYPASS=1 git ...\n");
  process.exit(2);
}
const script = repo + "/scripts/pr-preflight.sh";
if (!fs.existsSync(script)) process.exit(0);
const r = cp.spawnSync("bash", [script, "--quick"], { cwd: repo, encoding: "utf8", timeout: 90000 });
// 1 = a check failed; 2 or null = the preflight could not run here (no base ref, timeout): do not block on that.
if (r.status !== 1) process.exit(0);
process.stderr.write("PUSH GATE - blocked git push in " + repo + "\n" + (r.stdout || "") + (r.stderr || "") +
  "Fix the commit message before the first push (a pushed commit needs a force-push to reword).\n" +
  "Bypass (logged): SHIP_BYPASS=1 git push ...\n");
process.exit(2);
'
