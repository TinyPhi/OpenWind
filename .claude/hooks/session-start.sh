#!/usr/bin/env bash
# session-start.sh — SessionStart
# Injects the delivery-guardrail rules into context every session as a reminder. These are
# best-effort nudges, not an enforcement boundary (the body text says so explicitly).
cat <<'EOF'
OpenWind delivery guardrails are ACTIVE (hooks fire only inside Claude Code; plain git + CI are unaffected).
They are best-effort guardrails, NOT a security boundary. The real gate is CI + required PR review.

Flow: PLAN (frozen plan-lock; human types "approve-plan") -> CODE (edits + tests, no mid-review) ->
REVIEW (one /review, + /security-review for auth/db/routes/files/secrets) -> DOCS (docs marker) ->
SHIP (exit condition, human types "approve-ship"). Never run a bare `git commit`.
Docs-only diff (Markdown under changelog.d/, the week-log or general docs; not specs, ADRs or the tracker): no plan, review or marker; CI and the PR review gate it.
Bypass envs (OPENWIND_GATE, SHIP_BYPASS, OPENWIND_OFFLIMITS) are logged to .claude/state/bypass.log.
When the unit is done, run .claude/hooks/mark-done.sh; the Stop hook then checks it is all committed.

Full description of every hook, gate and toggle: .claude/README.md. Completion contract:
.claude/references/definition-of-done.md. Scope and off-limits: CLAUDE.md.
EOF

# Surface working context if present (folded from PR #132's PROGRESS/BLOCKERS idea, path-fixed).
REPO="$(git rev-parse --show-toplevel 2>/dev/null || echo "${CLAUDE_PROJECT_DIR:-$PWD}")"
for f in BLOCKERS.md PROGRESS.md; do
  if [ -f "$REPO/$f" ]; then
    echo
    echo "=== $f (latest) ==="
    tail -40 "$REPO/$f"
  fi
done
exit 0

