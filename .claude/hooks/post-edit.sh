#!/usr/bin/env bash
# post-edit.sh — PostToolUse(Write|Edit)
# 1. ESLint (--max-warnings=0) on the edited .ts/.tsx file; a failure exits 2 so the lint
#    output reaches the agent immediately instead of surfacing at the exit condition.
# 2. A Write of a migration .sql file reminds the agent about tenant isolation tests.
# Reads tool_input.file_path from stdin JSON. The old inline hooks read a
# CLAUDE_TOOL_INPUT_FILE_PATH env var that Claude Code does not set, so neither ever fired.
# Worktree-aware like the other hooks: the repo resolves from the edited file's path.
FALLBACK_REPO="$(git rev-parse --show-toplevel 2>/dev/null || echo "${CLAUDE_PROJECT_DIR:-$PWD}")"
export FALLBACK_REPO
export LIBDIR="${CLAUDE_PROJECT_DIR:-$FALLBACK_REPO}/.claude/hooks/lib"
exec node -e '
const fs = require("fs");
const cp = require("child_process");
const ctx = require(process.env.LIBDIR + "/context.js");
let input = {};
try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch (e) {}
const tool = input.tool_name || "";
if (tool !== "Write" && tool !== "Edit") process.exit(0);
const fp = (input.tool_input || {}).file_path || "";
if (!fp) process.exit(0);
const repo = ctx.repoRootFromAnchor(fp, process.env.FALLBACK_REPO);
const rel = ctx.relPath(repo, fp);
if (rel === ".." || rel.startsWith("../") || require("path").isAbsolute(rel)) process.exit(0);

if (/\.tsx?$/.test(rel) && fs.existsSync(repo + "/" + rel)) {
  const r = cp.spawnSync("npx", ["eslint", "--max-warnings=0", rel], { cwd: repo, encoding: "utf8", timeout: 90000 });
  const all = (r.stdout || "") + (r.stderr || "");
  // A file outside every tsconfig project is not lintable by typed rules; that is not a lint finding.
  const unlintable = /was not found in any of the provided project/.test(all);
  if (r.status === null) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "eslint did not finish for " + rel + " (" + (r.error ? r.error.code || r.error.message : "timeout") + "); run pnpm lint before relying on it."
      }
    }) + "\n");
    process.exit(0);
  }
  if (r.status !== 0 && !unlintable) {
    const out = all.split("\n").slice(-20).join("\n");
    process.stderr.write("eslint failed for " + rel + ":\n" + out + "\n");
    process.exit(2);
  }
}

if (tool === "Write" && /\/migrations\/[^/]*\.sql$/.test("/" + rel)) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: "New migration: add isolation tests in tests/isolation/ for any new tenant-scoped tables (see .claude/rules/db-conventions.md)."
    }
  }) + "\n");
}
process.exit(0);
'
