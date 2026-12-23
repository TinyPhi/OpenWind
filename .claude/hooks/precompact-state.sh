#!/usr/bin/env bash
# precompact-state.sh — PreCompact
# Compaction summaries drop the delivery-gate state the hooks depend on. Print the current
# branch's plan-lock (approval + unmet acceptance criteria) so the summary carries it.
# stdout becomes instructions for the compaction summary. Never blocks (always exit 0).
REPO="$(git rev-parse --show-toplevel 2>/dev/null || echo "${CLAUDE_PROJECT_DIR:-$PWD}")"
export REPO
export LIBDIR="${CLAUDE_PROJECT_DIR:-$REPO}/.claude/hooks/lib"
exec node -e '
const ctx = require(process.env.LIBDIR + "/context.js");
const repo = process.env.REPO;
const branch = ctx.branchOf(repo);
const plan = ctx.readJSON(ctx.statePath(repo, "plan", branch));
const lines = ["Preserve this delivery-gate state in the summary (branch " + branch + "):"];
if (!plan) {
  lines.push("- No plan-lock for this branch.");
} else {
  lines.push("- Plan-lock approved: " + (plan.approved ? "yes" : "NO (waiting for the human to type approve-plan)"));
  const open = (plan.acceptance_criteria || []).filter((c) => !c.done);
  lines.push("- Unmet acceptance criteria: " + (open.length ? "" : "none"));
  for (const c of open) lines.push("  - " + c.id + ": " + c.text);
}
lines.push("- Gates: review, docs marker and the human approve-ship must all match the final diff before commit (a docs-only diff needs none of them). Never run a bare git commit.");
process.stdout.write(lines.join("\n") + "\n");
process.exit(0);
'
