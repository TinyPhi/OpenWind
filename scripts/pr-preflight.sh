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
# Exit: 0 all checks pass, 1 a check found a problem, 2 a check could not run (nothing is known to be wrong).
# Only commits this push would publish for the first time are checked (not merges, nothing already on the base
# or on the upstream), one message at a time.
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

# The commits to check are the ones this push would publish for the first time: reachable from HEAD but from neither the
# base nor the branch's pushed copy, and not merges. Merging main into a published branch brings in main's own commits,
# and about one in five has a header over 100 characters once GitHub adds the PR number; the author cannot fix those.
# A branch cut from origin/main tracks origin/main, which is the base and not a pushed copy of this branch.
UP_NAME="$(git rev-parse --abbrev-ref '@{upstream}' 2>/dev/null || true)"
if [ -n "$UP_NAME" ] && [ "$UP_NAME" != "${BASE#refs/remotes/}" ] && git rev-parse --verify -q "$UP_NAME" >/dev/null; then
  COMMITS="$(git rev-list --no-merges --reverse HEAD --not "$BASE" "$UP_NAME")"
else
  COMMITS="$(git rev-list --no-merges --reverse HEAD --not "$BASE")"
fi

# A worktree usually has no node_modules of its own: fall back to the main checkout's tools. tool_root prints the
# checkout where the tool was found, so the config that goes with it (its `extends` resolves from the config's own
# directory) comes from the same place.
MAIN="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"
tool_root() {
  for d in "$REPO" "${CLAUDE_PROJECT_DIR:-$MAIN}" "$MAIN"; do
    [ -x "$d/node_modules/.bin/$1" ] && {
      echo "$d"
      return 0
    }
  done
  return 1
}
tool() {
  local r
  r="$(tool_root "$1")" || return 1
  echo "$r/node_modules/.bin/$1"
}

# fail: a check found a problem (exit 1). broken: a check could not run (exit 2), which is not the author's fault
# and must not be reported as a failure.
fail=0
broken=0
bad() {
  echo "  ✗ $1"
  fail=1
}
cant() {
  echo "  ? $1"
  broken=1
}
good() { echo "  ✓ $1"; }
skip() { echo "  - $1"; }

echo "== commit messages (commitlint) =="
if [ -z "$COMMITS" ]; then
  skip "no unpushed commits"
elif CR="$(tool_root commitlint)"; then
  CL="$CR/node_modules/.bin/commitlint"
  CFG="$CR/commitlint.config.ts"
  [ -f "$CFG" ] || CFG="$REPO/commitlint.config.ts"
  n=0
  for c in $COMMITS; do
    if OUT="$(git log -1 --format=%B "$c" | "$CL" --no-color --config "$CFG" 2>&1)"; then
      n=$((n + 1))
    elif printf '%s\n' "$OUT" | grep -qE '^✖'; then
      bad "commit $(git rev-parse --short "$c") fails commitlint; reword it BEFORE pushing (a pushed commit needs a force-push):"
      printf '%s\n' "$OUT" | grep -E '^(⧗|✖)' | sed 's/^/        /'
    else
      cant "commitlint could not run on $(git rev-parse --short "$c") (not a message problem):"
      printf '%s\n' "$OUT" | tail -3 | sed 's/^/        /'
      break
    fi
  done
  [ "$fail" = "0" ] && [ "$broken" = "0" ] && good "all $n unpushed commit messages pass"
else
  skip "commitlint is not installed (run pnpm install)"
fi

if [ "$QUICK" = "0" ]; then
  CHANGED="$(git diff --name-only --diff-filter=AMR "$MB"...HEAD)"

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

  echo "== module names in engine and app code (CI: pnpm test:scripts) =="
  if TX="$(tool tsx)"; then
    if OUT="$("$TX" scripts/check-module-names.ts 2>&1)"; then
      good "no new module name in engine or app code"
    else
      bad "a module name appears in engine or app code (scripts/module-name-baseline.json):"
      printf '%s\n' "$OUT" | grep '^\[check-module-names\]' | sed 's/^/        /'
    fi
  else
    skip "tsx is not installed (run pnpm install)"
  fi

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

if [ "$fail" != "0" ]; then
  echo "pr-preflight: FAILED" >&2
  exit 1
fi
if [ "$broken" != "0" ]; then
  echo "pr-preflight: a check could not run (see ? above); nothing was found wrong" >&2
  exit 2
fi
echo "pr-preflight: OK"
exit 0
