#!/usr/bin/env bash
# pr-preflight.sh — catch what CI would fail on, before the branch's first push.
#
# A published commit cannot be reworded without a force-push, so a commit message that fails
# commitlint has to be found before the push, not after. Run it by hand (pnpm pr:preflight) or
# let the Claude push gate run the --quick form on every `git push`.
#
# Usage: scripts/pr-preflight.sh [--quick] [--title "<PR title>"]
#   --quick   commit messages only (what the push gate runs)
#   --title   the PR title, so the [skip-tests-check] / [skip-isolation-check] escapes are honoured
# Env: PREFLIGHT_BASE (default origin/main)
#
# Why this exists next to husky: core.hooksPath is `.husky/_`, a generated and gitignored directory,
# so a new git worktree has no commit hooks at all (no commitlint, no lint-staged).
set -uo pipefail

QUICK=0
TITLE="${PR_TITLE:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --quick) QUICK=1 ;;
    --title)
      TITLE="${2:-}"
      shift
      ;;
    *)
      echo "pr-preflight: unknown argument: $1" >&2
      exit 2
      ;;
  esac
  shift
done

REPO="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "pr-preflight: not inside a git repository" >&2
  exit 2
}
cd "$REPO" || exit 2
BASE="${PREFLIGHT_BASE:-origin/main}"
git rev-parse --verify -q "$BASE" >/dev/null || {
  echo "pr-preflight: $BASE not found (run: git fetch origin main)" >&2
  exit 2
}
MB="$(git merge-base "$BASE" HEAD)"
# Only commits that are not on the remote yet: a published commit cannot be fixed, so re-checking it
# would block every later push.
# A branch cut from origin/main tracks origin/main, which is the base and not a pushed copy of this branch.
UP_NAME="$(git rev-parse --abbrev-ref '@{upstream}' 2>/dev/null || true)"
if [ -n "$UP_NAME" ] && [ "$UP_NAME" != "${BASE#refs/remotes/}" ] && UP="$(git rev-parse --verify -q "$UP_NAME")"; then
  FROM="$(git merge-base "$UP" HEAD)"
else
  FROM="$MB"
fi

# A worktree usually has no node_modules of its own: fall back to the main checkout's tools.
MAIN="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"
tool() {
  for d in "$REPO" "${CLAUDE_PROJECT_DIR:-$MAIN}" "$MAIN"; do
    [ -x "$d/node_modules/.bin/$1" ] && {
      echo "$d/node_modules/.bin/$1"
      return 0
    }
  done
  return 1
}

fail=0
bad() {
  echo "  ✗ $1"
  fail=1
}
good() { echo "  ✓ $1"; }
skip() { echo "  - $1"; }

echo "== commit messages (commitlint) =="
if [ "$(git rev-parse HEAD)" = "$(git rev-parse "$FROM")" ]; then
  skip "no unpushed commits"
elif CL="$(tool commitlint)"; then
  # The config extends @commitlint/config-conventional, resolved from the config file's own directory, so a
  # worktree with no node_modules has to use the main checkout's copy of the config.
  CFG="$REPO/commitlint.config.ts"
  [ -d "$REPO/node_modules" ] || CFG="${CLAUDE_PROJECT_DIR:-$MAIN}/commitlint.config.ts"
  if OUT="$("$CL" --config "$CFG" --from "$FROM" --to HEAD 2>&1)"; then
    good "every unpushed commit message passes"
  else
    bad "a commit message fails commitlint; fix it BEFORE pushing (a pushed commit needs a force-push to reword):"
    if printf '%s\n' "$OUT" | grep -qE '^(⧗|✖)'; then
      printf '%s\n' "$OUT" | grep -E '^(⧗|✖)' | sed 's/^/        /'
    else
      printf '%s\n' "$OUT" | tail -5 | sed 's/^/        /'
    fi
  fi
else
  skip "commitlint is not installed (run pnpm install)"
fi

if [ "$QUICK" = "0" ]; then
  CHANGED="$(git diff --name-only --diff-filter=AM "$MB"...HEAD)"

  echo "== formatting (prettier) =="
  FILES="$(printf '%s\n' "$CHANGED" | grep -E '\.(ts|tsx|md|json)$' || true)"
  if [ -z "$FILES" ]; then
    skip "no ts/tsx/md/json files changed"
  elif PR="$(tool prettier)"; then
    # shellcheck disable=SC2086 # file names in this repo have no spaces
    if "$PR" --check $FILES >/dev/null 2>&1; then
      good "changed files are formatted"
    else
      bad "prettier would change these files (run: pnpm exec prettier --write <file>):"
      # shellcheck disable=SC2086
      "$PR" --check $FILES 2>&1 | grep '^\[warn\]' | grep -v 'Code style' | sed 's/^\[warn\] /        /'
    fi
  else
    skip "prettier is not installed (run pnpm install)"
  fi

  echo "== contribution guardrails (CI: Contribution guardrails) =="
  GR="$(mktemp)"
  if PR_TITLE="$TITLE" bash scripts/check-contribution-guardrails.sh "$MB" >"$GR" 2>&1; then
    good "guardrails pass${TITLE:+ (PR title considered)}"
  else
    bad "guardrails fail (pass --title with the PR title if it carries a [skip-...] token):"
    grep -E '^\s+(✗|[^✓=])' "$GR" | sed 's/^/    /'
  fi
  rm -f "$GR"

  echo "== scripts typecheck =="
  if printf '%s\n' "$CHANGED" | grep -qE '^scripts/.*\.ts$'; then
    if TSC="$(tool tsc)" && [ -d "$REPO/node_modules" ]; then
      if OUT="$("$TSC" -p scripts/tsconfig.check.json 2>&1)"; then
        good "scripts typecheck passes"
      else
        bad "scripts typecheck fails:"
        printf '%s\n' "$OUT" | grep 'error TS' | sed 's/^/        /'
      fi
    else
      skip "this worktree has no node_modules; run pnpm typecheck:scripts after pnpm install"
    fi
  else
    skip "no scripts/*.ts changed"
  fi
fi

if [ "$fail" = "0" ]; then
  echo "pr-preflight: OK"
else
  echo "pr-preflight: FAILED" >&2
fi
exit "$fail"
