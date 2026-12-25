#!/usr/bin/env bash
# test-claude-hooks.sh — unit tests for the Claude Code guardrail hooks.
# Runs in CI (contribution-guardrails workflow). Feeds each hook sample stdin and asserts
# its block (exit 2) / allow (exit 0) behaviour, so a PR that breaks a gate's logic fails
# CI instead of silently weakening enforcement. NOTE: the full gate-chain happy-path
# assertions are skipped locally when the working tree has uncommitted changes — they
# always run in CI's clean checkout. No network. Side effects (a temp file + .claude/state)
# are cleaned up on exit (existing .claude/state is saved and restored).
# Running it on a machine with other worktrees: a plan-lock or review pending in another worktree makes
# the bare "approve-plan" and "approve-ship" prompts ambiguous. On one such machine three tests (the dod_met
# default, the approve-plan stamp and edit-gate after approval) failed on the unmodified branch too, most
# likely for that reason. If they fail locally, rerun in a clean clone; CI's clean checkout is the reference run.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
# Hermetic: an owner's graduated-trust and bypass switches (in the shell or in settings.local.json), and a
# CLAUDE_PROJECT_DIR that points at another checkout, change what the hooks do and would test the wrong code.
# Assertions that need one of them set it themselves.
unset OPENWIND_AUTOPASS OPENWIND_PLAN_AUTOPASS OPENWIND_OFFLIMITS OPENWIND_GATE OPENWIND_ALLOW_MODULE_TS SHIP_BYPASS CLAUDE_PROJECT_DIR
H=.claude/hooks
PASS=0
FAIL=0
TMP=.claude/_hooktest_tmp.ts
DOCTMP=docs/_hooktest_tmp.md

# State is keyed by branch (.claude/state/<kind>/<branch-slug>.json) — resolve this
# checkout's slug once so every path below points at the file the hooks actually use.
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
SLUG="$(node -e 'console.log(require(require("path").resolve(process.argv[1],"lib/context.js")).slug(process.argv[2]))' "$H" "$BRANCH")"
PLAN_JSON=".claude/state/plan/$SLUG.json"
REVIEW_JSON=".claude/state/review/$SLUG.json"
PASS_APPROVED_JSON=".claude/state/pass-approved/$SLUG.json"
CLAIMED_DONE=".claude/state/claimed-done/$SLUG"

# Save any live gate state before tests mutate it, restore on exit so running
# this script locally mid-session doesn't destroy plan.json / review.json / etc.
# Then START from a clean state dir too: a real approved plan-lock for the CURRENT
# branch (from actual mid-session use) would otherwise leak into the "no plan yet ->
# blocked" assertions below and fail them for reasons unrelated to the hooks under
# test. CI's checkout is already state-less, so this is a no-op there.
_STATE_BACKUP=
if [ -d .claude/state ]; then
  _STATE_BACKUP="$(mktemp -d)"
  cp -r .claude/state/. "$_STATE_BACKUP/"
  rm -rf .claude/state
fi

cleanup() {
  git reset -q -- "$TMP" "$DOCTMP" 2>/dev/null || true
  rm -f "$TMP" "$DOCTMP"
  rm -rf .claude/state
  if [ -n "${_STATE_BACKUP:-}" ] && [ -d "$_STATE_BACKUP" ]; then
    mkdir -p .claude/state
    cp -r "$_STATE_BACKUP/." .claude/state/
    rm -rf "$_STATE_BACKUP"
  fi
}
trap cleanup EXIT

ck() { # ck <expected> <label> <got>
  if [ "$3" = "$1" ]; then echo "  ok    $2"; PASS=$((PASS + 1)); else echo "  FAIL  $2 (expected $1, got $3)"; FAIL=$((FAIL + 1)); fi
}
hook() { printf '%s' "$2" | "$H/$1" >/dev/null 2>&1; echo $?; }
# approve_prompt <directive> [lead-in]: the human prompt that approves. A bare directive is ambiguous (and correctly
# refused) when another worktree of this repo has a pending plan-lock, so name the branch whenever there is one.
# CI has a single checkout, so the bare form keeps being exercised there.
approve_prompt() {
  if [ "$(git worktree list | wc -l | tr -d ' ')" -gt 1 ]; then
    case "$BRANCH" in
      */*)
        printf '{"prompt":"%s%s %s"}' "${2:-}" "$1" "$BRANCH"
        return
        ;;
    esac
  fi
  printf '{"prompt":"%s%s"}' "${2:-}" "$1"
}

echo "syntax:"
for f in "$H"/*.sh; do bash -n "$f" && echo "  ok    $f" || { echo "  FAIL  $f"; FAIL=$((FAIL + 1)); }; done

echo "context.js (large command output, #698):"
BIG=$((2 * 1024 * 1024))
ck "$BIG" "shBuf returns >1 MiB output in full (not an empty buffer)" "$(node -e 'const c=require(require("path").resolve(process.argv[1],"lib/context.js"));process.stdout.write(String(c.shBuf("head -c "+process.argv[2]+" /dev/zero",".").length))' "$H" "$BIG")"
ck "$BIG" "sh returns >1 MiB output in full (not an empty string)" "$(node -e 'const c=require(require("path").resolve(process.argv[1],"lib/context.js"));process.stdout.write(String(c.sh("head -c "+process.argv[2]+" /dev/zero | tr \"\\\\0\" x",".").length))' "$H" "$BIG")"

echo "context.js (target directory from a Bash command):"
# tdir <cmd> <base>: what targetDirFromCommand returns, backslashes made forward for comparison.
tdir() { MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL="*" node -e 'const c=require(require("path").resolve(process.argv[1],"lib/context.js"));process.stdout.write(String(c.targetDirFromCommand(process.argv[2],process.argv[3])).replace(/\\/g,"/"))' "$H" "$1" "$2"; }
# native <path> <platform>: toNativePath under an explicit platform, so the win32 branch is tested on any OS.
native() { MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL="*" node -e 'const c=require(require("path").resolve(process.argv[1],"lib/context.js"));process.stdout.write(c.toNativePath(process.argv[2],process.argv[3]))' "$H" "$1" "$2"; }
ck "D:/myrepo/x" "win32: Git Bash /d/... becomes D:/..." "$(native /d/myrepo/x win32)"
ck "C:/" "win32: a bare /c becomes C:/" "$(native /c win32)"
ck "/tmp/x" "win32: a longer top-level name is not a drive" "$(native /tmp/x win32)"
ck "D:/x" "win32: a drive path is unchanged" "$(native D:/x win32)"
ck "/d/myrepo/x" "linux: /d/... is an ordinary directory" "$(native /d/myrepo/x linux)"
ck "/d/myrepo/x" "darwin: /d/... is an ordinary directory" "$(native /d/myrepo/x darwin)"
TD_ROOT="$(mktemp -d)"
mkdir -p "$TD_ROOT/with space/sub" "$TD_ROOT/plain/sub"
# Node's spelling of the temp dir: on Git Bash /tmp/... is a mount Node cannot see, so use the drive form.
if command -v cygpath >/dev/null 2>&1; then TD="$(cygpath -m "$TD_ROOT")"; else TD="$TD_ROOT"; fi
ck "$TD/plain" "-C <abs path> takes the whole path, not a prefix" "$(tdir "git -C $TD/plain status" /)"
ck "$TD/plain/sub" "-C <rel path> resolves against the preceding cd" "$(tdir "cd $TD/plain && git -C sub status" /)"
ck "$TD/with space" "-C \"<path with space>\"" "$(tdir "git -C \"$TD/with space\" status" /)"
ck "$TD/with space" "-C '<path with space>'" "$(tdir "git -C '$TD/with space' status" /)"
ck "$TD/with space" "cd \"<path with space>\" &&" "$(tdir "cd \"$TD/with space\" && git status" /)"
ck "$TD/plain" "cd <abs path> &&" "$(tdir "cd $TD/plain && git status" /)"
ck "$TD/plain/sub" "relative cd after an absolute one" "$(tdir "cd $TD/plain && cd sub && git status" /)"
ck "null" "no cd / -C: no target" "$(tdir "git status" /)"
ck "null" "a missing directory: no target" "$(tdir "git -C $TD/missing status" /)"
case "$TD" in
  [A-Za-z]:/*)
    TD_GB="/$(printf '%s' "${TD:0:1}" | tr '[:upper:]' '[:lower:]')${TD:2}"
    ck "$TD/plain" "win32: cd /<drive>/... (Git Bash form)" "$(tdir "cd $TD_GB/plain && git status" /)"
    ck "$TD/plain" "win32: -C /<drive>/... (Git Bash form)" "$(tdir "git -C $TD_GB/plain status" /)"
    ;;
  *) echo "  skip  Git Bash drive-path forms (not a Windows checkout)" ;;
esac
rm -rf "$TD_ROOT"

echo "edit-gate (source-only, tests exempt):"
ck 0 "docs under packages/ not gated" "$(hook edit-gate.sh '{"tool_name":"Write","tool_input":{"file_path":"packages/db/README.md"}}')"
ck 2 ".ts under packages/ gated" "$(hook edit-gate.sh '{"tool_name":"Write","tool_input":{"file_path":"packages/db/x.ts"}}')"
ck 2 ".sql under modules/ gated" "$(hook edit-gate.sh '{"tool_name":"Write","tool_input":{"file_path":"modules/crm/002.sql"}}')"
ck 0 "test files exempt" "$(hook edit-gate.sh '{"tool_name":"Write","tool_input":{"file_path":"packages/db/foo.test.ts"}}')"
ck 2 ".mts under packages gated" "$(hook edit-gate.sh '{"tool_name":"Write","tool_input":{"file_path":"packages/db/x.mts"}}')"
ck 0 "outside source roots ignored" "$(hook edit-gate.sh '{"tool_name":"Edit","tool_input":{"file_path":"docs/x.md"}}')"

echo "commit-gate (bypass anchoring):"
ck 2 "SHIP_BYPASS token in -m message does NOT bypass" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git commit -m \"SHIP_BYPASS=1 x\""}}')"
ck 0 "SHIP_BYPASS prefix bypasses (standalone)" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"SHIP_BYPASS=1 git commit -m x"}}')"
ck 0 "SHIP_BYPASS prefix bypasses (mid-compound)" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"cd /tmp && SHIP_BYPASS=1 git commit -m x"}}')"
ck 0 "non-commit git command ignored" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git status"}}')"
ck 0 "quoted subcommand git \"commit\" is a best-effort miss (allowed; quotes = data)" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git \"commit\" -m x"}}')"
ck 2 "git -c k=v commit still gated" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git -c user.name=A commit -m x"}}')"
ck 0 "grep mentioning \"git commit\" NOT gated" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"grep -r \"git commit\" docs/"}}')"
ck 0 "echo mentioning git commit NOT gated" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"echo \"remember to git commit later\""}}')"
# A quoted word after -C or -c is an argument, not data to drop: dropping it lets the flag swallow `commit` (#1492).
ck 2 'git -C "<path with space>" commit gated' "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git -C \"a b\" commit -m x"}}')"
ck 2 'git -C "<path>" commit gated (no space in the path)' "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git -C \".\" commit -m x"}}')"
ck 2 "git -C '<path with space>' commit gated" "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git -C '\''a b'\'' commit -m x"}}')"
ck 2 'git -c "<k=v with space>" commit gated' "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git -c \"user.name=A B\" commit -m x"}}')"
ck 0 'grep for git -C "x" commit NOT gated' "$(hook commit-gate.sh '{"tool_name":"Bash","tool_input":{"command":"grep -r \"git -C x commit\" docs/"}}')"

echo "push-gate (a quoted -C path is not a hiding place):"
ck 2 'commit and push together behind a quoted -C path blocked' "$(hook push-gate.sh '{"tool_name":"Bash","tool_input":{"command":"git -C \"a b\" commit -m x && git -C \"a b\" push"}}')"
ck 0 "git push inside a quoted string ignored" "$(hook push-gate.sh '{"tool_name":"Bash","tool_input":{"command":"echo \"git push\""}}')"

echo "destructive-guard:"
ck 2 "rm -rf / blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}')"
ck 2 "rm --recursive --force ~ blocked (long form)" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"rm --recursive --force ~/data"}}')"
ck 0 "rm -rf node_modules allowed" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"rm -rf node_modules"}}')"
ck 2 "rm -rf quoted root blocked (no quote-hiding)" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"rm -rf \"/\""}}')"
ck 2 "rm -rf glob blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"rm -rf ./*"}}')"
ck 2 "find -delete blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"find . -name x -delete"}}')"
ck 0 "rm -rf subdir glob allowed (dist/*.map)" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"rm -rf dist/*.map"}}')"
ck 0 "truncate grow allowed (-s 100M)" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"truncate -s 100M sparsefile"}}')"
ck 2 "git push --force blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"git push --force"}}')"
ck 2 "git push +refspec force blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"git push origin +main"}}')"
ck 0 "normal git push allowed (no force)" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"git push origin main"}}')"
ck 2 "git commit --no-verify blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"git commit --no-verify -m x"}}')"
ck 2 "git commit -anm combined flag blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"git commit -anm wip"}}')"
ck 0 "commit msg mentioning -n flag NOT blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"git commit -m \"fix: handle -n flag in parser\""}}')"
ck 2 "git commit --no-verify AFTER -m still blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"git commit -m x --no-verify"}}')"
ck 2 "rm -rf .. (bare parent) blocked" "$(hook destructive-guard.sh '{"tool_name":"Bash","tool_input":{"command":"rm -rf .."}}')"

echo "protected-paths:"
ck 2 "modules/*.ts blocked" "$(hook protected-paths.sh '{"tool_name":"Write","tool_input":{"file_path":"modules/crm/x.ts"}}')"
ck 2 ".env* blocked" "$(hook protected-paths.sh '{"tool_name":"Write","tool_input":{"file_path":".env.local"}}')"
ck 2 "ADR files blocked" "$(hook protected-paths.sh '{"tool_name":"Edit","tool_input":{"file_path":"docs/decisions/ADR-001-multitenancy.md"}}')"
ck 2 "prod.env (non-dotfile secret) blocked" "$(hook protected-paths.sh '{"tool_name":"Write","tool_input":{"file_path":"apps/api/prod.env"}}')"
ck 0 ".env.example allowed" "$(hook protected-paths.sh '{"tool_name":"Write","tool_input":{"file_path":".env.example"}}')"
ck 0 "modules stub index.ts allowed by config-first" "$(hook protected-paths.sh '{"tool_name":"Write","tool_input":{"file_path":"modules/crm/index.ts"}}')"
ck 2 "any workflow file blocked" "$(hook protected-paths.sh '{"tool_name":"Write","tool_input":{"file_path":".github/workflows/deploy.yml"}}')"
# pp <tool> <path>: build the JSON with printf, since a "{a,b}" literal inside $(...) gets split.
pp() { printf '{"tool_name":"%s","tool_input":{"file_path":"%s"}}' "$1" "$2" | "$H/protected-paths.sh" >/dev/null 2>&1; echo $?; }
PP_OUTSIDE="$(mktemp -d)/scratch.json"
ck 0 "file outside every repo not governed" "$(pp Write "$PP_OUTSIDE")"
rmdir "$(dirname "$PP_OUTSIDE")" 2>/dev/null
PP_BASE="$(mktemp -d)"
PP_WT="$PP_BASE/ow-hooktest-pp"
if git show-ref --verify --quiet refs/heads/develop; then
  echo "  skip  integration-branch worktree case (a local develop branch already exists)"
elif ! git worktree add -q -b develop "$PP_WT" HEAD >/dev/null 2>&1; then
  echo "  skip  integration-branch worktree case (could not create a develop worktree)"
else
  ck 2 "edit in a worktree on an integration branch blocked (branch read from the file's worktree)" "$(pp Write "$PP_WT/docs/x.md")"
  ck 0 "main checkout on a work branch unaffected by that worktree" "$(hook protected-paths.sh '{"tool_name":"Write","tool_input":{"file_path":"docs/x.md"}}')"
  git worktree remove --force "$PP_WT" >/dev/null 2>&1
  git branch -q -D develop >/dev/null 2>&1
fi
PP_WT2="$PP_BASE/ow-hooktest-pp2"
if git worktree add -q -b "hooktest/pp-$$" "$PP_WT2" HEAD >/dev/null 2>&1; then
  ck 2 "ADR path rule applies inside a worktree" "$(pp Edit "$PP_WT2/docs/decisions/ADR-001-multitenancy.md")"
  ck 2 "workflow path rule applies inside a worktree" "$(pp Write "$PP_WT2/.github/workflows/deploy.yml")"
  ck 0 "ordinary file in a work-branch worktree allowed" "$(pp Write "$PP_WT2/docs/x.md")"
  git worktree remove --force "$PP_WT2" >/dev/null 2>&1
  git branch -q -D "hooktest/pp-$$" >/dev/null 2>&1
else
  echo "  skip  worktree path-rule cases (could not create a test worktree in this environment)"
fi
rmdir "$PP_BASE" 2>/dev/null

echo "verify-stop (sentinel-gated):"
ck 0 "no claimed-done sentinel -> allows stop" "$(hook verify-stop.sh '{"hook_event_name":"Stop"}')"

echo "ship-cleanup (clean up only when commit landed):"
mkdir -p "$(dirname "$REVIEW_JSON")" "$(dirname "$CLAIMED_DONE")"
HEAD=$(git rev-parse HEAD)
printf '{"branch":"%s","head_sha":"%s","diff_sha":"z"}' "$BRANCH" "$HEAD" >"$REVIEW_JSON"
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | "$H/ship-cleanup.sh" >/dev/null 2>&1
[ -f "$REVIEW_JSON" ]
ck 0 "keeps review when HEAD unchanged (commit failed)" $?
printf '{"branch":"%s","head_sha":"deadbeef","diff_sha":"z"}' "$BRANCH" >"$REVIEW_JSON"
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | "$H/ship-cleanup.sh" >/dev/null 2>&1
[ -f "$REVIEW_JSON" ]
ck 1 "deletes review when HEAD advanced (commit landed)" $?
printf '{"branch":"%s","head_sha":"deadbeef","diff_sha":"z"}' "$BRANCH" >"$REVIEW_JSON"
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git -C \"a b\" commit -m x"}}' | "$H/ship-cleanup.sh" >/dev/null 2>&1
[ -f "$REVIEW_JSON" ]
ck 1 "deletes review when HEAD advanced after a commit behind a quoted -C path" $?
printf '{"branch":"%s","diff_sha":"z"}' "$BRANCH" >"$REVIEW_JSON"
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | "$H/ship-cleanup.sh" >/dev/null 2>&1
[ -f "$REVIEW_JSON" ]
ck 0 "keeps review that records no HEAD (nothing proves the commit landed)" $?
rm -f "$REVIEW_JSON"
: >"$CLAIMED_DONE"
printf '%s' '{"tool_name":"Bash","tool_input":{"command":"SHIP_BYPASS=1 git commit -m x"}}' | "$H/ship-cleanup.sh" >/dev/null 2>&1
[ -f "$CLAIMED_DONE" ]
ck 0 "keeps claimed-done when no review (bypass and docs-only paths)" $?

echo "commit-gate B2 / write-review dod_met (with a controlled diff):"
printf 'export const _t = 1;\n' >"$TMP"
git add "$TMP"
printf '%s' '{"track":"t","acceptance_criteria":[{"text":"x"}],"scope_paths":["**"]}' | "$H/write-plan.sh" set - >/dev/null 2>&1
approve_prompt approve-plan | "$H/approval-gate.sh" >/dev/null 2>&1
printf '%s' '{}' | "$H/write-review.sh" - --allow-no-tests >/dev/null 2>&1
grep -q '"dod_met": false' "$REVIEW_JSON"
ck 0 "absent dod_met defaults to false" $?
printf 'export const _u = 2;\n' >>"$TMP"
OUT=$(printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | "$H/commit-gate.sh" 2>&1)
printf '%s' "$OUT" | grep -q "unstaged changes present"
ck 0 "commit-gate flags unstaged changes" $?

echo "human approval (agent cannot self-approve):"
rm -rf .claude/state
git reset -q -- "$TMP" 2>/dev/null || true
printf '%s' '{"track":"t","acceptance_criteria":[{"text":"x"}],"scope_paths":["**"]}' | "$H/write-plan.sh" set - >/dev/null 2>&1
grep -q '"approved": false' "$PLAN_JSON"
ck 0 "draft plan is approved:false" $?
"$H/write-plan.sh" approve >/dev/null 2>&1
ck 1 "agent self-approve (write-plan.sh approve) is refused" $?
approve_prompt approve-plan "please " | "$H/approval-gate.sh" >/dev/null 2>&1
grep -q '"approved": true' "$PLAN_JSON"
ck 0 "human approve-plan prompt stamps approved:true" $?
rm -f "$PLAN_JSON"
printf '%s' '{"track":"t","acceptance_criteria":[{"text":"x"}],"scope_paths":["**"]}' | "$H/write-plan.sh" set - >/dev/null 2>&1
printf '%s' '{"prompt":"what does approve-plan do?"}' | "$H/approval-gate.sh" >/dev/null 2>&1
grep -q '"approved": false' "$PLAN_JSON"
ck 0 "question mentioning approve-plan does NOT approve" $?
approve_prompt approve-plan | "$H/approval-gate.sh" >/dev/null 2>&1  # re-approve so the edit-gate precondition holds
edit_after_approve=$(printf '%s' '{"tool_name":"Write","tool_input":{"file_path":"packages/db/x.ts"}}' | "$H/edit-gate.sh"; echo $?)
ck 0 "edit-gate allows source after human plan approval" $edit_after_approve

echo "approve-plan with two pending plan-locks (main + a worktree):"
AMB_BASE="$(mktemp -d)"
AMB_WT="$AMB_BASE/ow-hooktest-amb"
AMB_BRANCH="hooktest/amb-$$"
if git worktree add -q -b "$AMB_BRANCH" "$AMB_WT" HEAD >/dev/null 2>&1; then
  AMB_PLAN="$AMB_WT/.claude/state/plan/$(node -e 'console.log(require(require("path").resolve(process.argv[1],"lib/context.js")).slug(process.argv[2]))' "$H" "$AMB_BRANCH").json"
  draft_both() {
    rm -f "$PLAN_JSON" "$AMB_PLAN"
    printf '%s' '{"track":"t","acceptance_criteria":[{"text":"x"}],"scope_paths":["**"]}' | "$H/write-plan.sh" set - >/dev/null 2>&1
    (cd "$AMB_WT" && printf '%s' '{"track":"t","acceptance_criteria":[{"text":"x"}],"scope_paths":["**"]}' | "$OLDPWD/$H/write-plan.sh" set - >/dev/null 2>&1)
  }
  approved() { grep -q '"approved": true' "$1" && echo yes || echo no; }
  draft_both
  amb_out=$(printf '%s' '{"prompt":"approve-plan"}' | "$H/approval-gate.sh" 2>&1)
  ck "no no" "bare approve-plan with two pending approves neither" "$(approved "$PLAN_JSON") $(approved "$AMB_PLAN")"
  printf '%s' "$amb_out" | grep -q "approve-plan <branch>"
  ck 0 "ambiguity message says how to name the branch" $?
  printf '%s' "{\"prompt\":\"approve-plan $AMB_BRANCH\"}" | "$H/approval-gate.sh" >/dev/null 2>&1
  ck "no yes" "approve-plan <branch> approves only the named worktree branch" "$(approved "$PLAN_JSON") $(approved "$AMB_PLAN")"
  draft_both
  printf '%s' '{"prompt":"approve-plan hooktest/no-such-branch"}' | "$H/approval-gate.sh" >/dev/null 2>&1
  ck "no no" "approve-plan naming an unknown branch approves nothing" "$(approved "$PLAN_JSON") $(approved "$AMB_PLAN")"
  printf '%s' '{"prompt":"approve-plan now"}' | "$H/approval-gate.sh" >/dev/null 2>&1
  ck "no no" "a non-branch word after approve-plan does not pick one" "$(approved "$PLAN_JSON") $(approved "$AMB_PLAN")"
  git worktree remove --force "$AMB_WT" >/dev/null 2>&1
  git branch -q -D "$AMB_BRANCH" >/dev/null 2>&1
  rmdir "$AMB_BASE" 2>/dev/null
  approve_prompt approve-plan | "$H/approval-gate.sh" >/dev/null 2>&1  # single pending again: restore the approved main plan-lock
else
  echo "  skip  two-pending approve-plan (could not create a test worktree in this environment)"
fi

echo "approve-ship guard (no review = no pass-approved written):"
rm -f "$REVIEW_JSON" "$PASS_APPROVED_JSON"
printf '%s' '{"prompt":"how does approve-ship work?"}' | "$H/approval-gate.sh" >/dev/null 2>&1
[ -f "$PASS_APPROVED_JSON" ]
ck 1 "approve-ship keyword in question does NOT write pass-approved without a review" $?

echo "human pass-approval + full gate chain:"
printf 'export const _h = 1;\n' >"$TMP"
git add "$TMP"
printf '%s' '{"dod_met":true}' | "$H/write-review.sh" - --allow-no-tests >/dev/null 2>&1
docsmarker_out=$("$H/write-docs-marker.sh" --skip "hook test fixture, no doc surface" 2>&1); docsmarker_rc=$?
[ "$docsmarker_rc" != "0" ] && printf 'write-docs-marker.sh exit=%s: %s\n' "$docsmarker_rc" "$docsmarker_out" >&2
no_pass=$(printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | "$H/commit-gate.sh" 2>&1)
printf '%s' "$no_pass" | grep -q "no human pass-approval"
ck 0 "commit blocked without human pass-approval" $?
approve_prompt approve-ship | "$H/approval-gate.sh" >/dev/null 2>&1
OTHER=$(git status --porcelain | grep -v '_hooktest_tmp' || true)
if [ -n "$OTHER" ]; then
  echo "  skip  full-chain ALLOW assertions (working tree has uncommitted changes; these always run in CI's clean checkout — see header note)"
else
  with_pass_out=$(printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | "$H/commit-gate.sh" 2>&1); with_pass=$?
  ck 0 "full gate chain ALLOWS commit (plan+review+dod+docs marker+pass-approval, fully staged)" "$with_pass"
  [ "$with_pass" != "0" ] && printf '%s\n' "$with_pass_out" >&2
  rm -f "$PASS_APPROVED_JSON"
  autopass_out=$(printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}' | OPENWIND_AUTOPASS=1 "$H/commit-gate.sh" 2>&1); autopass=$?
  ck 0 "OPENWIND_AUTOPASS=1 skips the human pass-approval requirement" "$autopass"
  [ "$autopass" != "0" ] && printf '%s\n' "$autopass_out" >&2
fi

echo "mark-done produces the sentinel verify-stop checks:"
rm -f "$CLAIMED_DONE"
"$H/mark-done.sh" >/dev/null 2>&1
[ -f "$CLAIMED_DONE" ]
ck 0 "mark-done writes claimed-done" $?

echo "worktree-aware resolution (edit-gate anchors on file path, commit-gate on cd/-C target):"
WT_DIR="$(mktemp -d)/ow-hooktest-wt"
if git worktree add "$WT_DIR" HEAD >/dev/null 2>&1; then
  no_plan_in_wt=$(printf '%s' "{\"tool_name\":\"Write\",\"tool_input\":{\"file_path\":\"$WT_DIR/packages/db/x.ts\"}}" | "$H/edit-gate.sh"; echo $?)
  ck 2 "edit in worktree blocked (no plan-lock there) — not silently allowed" "$no_plan_in_wt"
  main_repo_unaffected=$([ -f "$PLAN_JSON" ] && echo present || echo absent)
  ck present "main checkout's own plan-lock untouched by worktree edit attempt" "$main_repo_unaffected"
  wt_commit=$(printf '%s' "{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"cd $WT_DIR && git commit -m x\"}}" | "$H/commit-gate.sh" 2>&1)
  printf '%s' "$wt_commit" | grep -q "$WT_DIR"
  ck 0 "commit-gate report references the worktree path, not the main checkout" $?
  chained_commit=$(printf '%s' "{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"cd /tmp && cd $WT_DIR && git commit -m x\"}}" | "$H/commit-gate.sh" 2>&1)
  printf '%s' "$chained_commit" | grep -q "$WT_DIR"
  ck 0 "commit-gate follows a chained cd to its LAST target, not the first hop" $?
  # Every way of naming the worktree must reach ITS state: blocked with the worktree in the report, and a
  # SHIP_BYPASS commit logged to the worktree's own .claude/state/bypass.log, never the main checkout's.
  # On Git Bash, WT_NODE is the drive form (D:/...) and WT_GB the Git Bash form (/d/...); elsewhere both are WT_DIR.
  if command -v cygpath >/dev/null 2>&1; then
    WT_NODE="$(cygpath -m "$WT_DIR")"
    # Not `cygpath -u`: it prints the /tmp mount, which only MSYS programs can see.
    WT_GB="/$(printf '%s' "${WT_NODE:0:1}" | tr '[:upper:]' '[:lower:]')${WT_NODE:2}"
  else
    WT_NODE="$WT_DIR"
    WT_GB="$WT_DIR"
  fi
  # The last two quote the -C path, double and single (#1492); the escaped quotes sit inside the JSON string.
  for form in "cd $WT_NODE && git commit -m x" "cd $WT_GB && git commit -m x" "git -C $WT_NODE commit -m x" "git -C $WT_GB commit -m x" "git -C \\\"$WT_NODE\\\" commit -m x" "git -C '$WT_NODE' commit -m x"; do
    out=$(printf '%s' "{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"$form\"}}" | "$H/commit-gate.sh" 2>&1)
    rc=$?
    printf '%s' "$out" | grep -q "$WT_NODE"
    ck "2 0" "commit-gate blocks against the worktree's state: $form" "$rc $?"
    rm -f "$WT_DIR/.claude/state/bypass.log"
    printf '%s' "{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"${form/git /SHIP_BYPASS=1 git }\"}}" | "$H/commit-gate.sh" >/dev/null 2>&1
    ck "0 yes" "commit-gate bypass logs to the worktree's state: $form" "$? $([ -f "$WT_DIR/.claude/state/bypass.log" ] && echo yes || echo no)"
  done
  git worktree remove "$WT_DIR" --force >/dev/null 2>&1
else
  echo "  skip  worktree-aware resolution (could not create a test worktree in this environment)"
fi

echo "post-edit (reads stdin, not the CLAUDE_TOOL_INPUT_FILE_PATH env var):"
# A fake ESLint script, run by node through OPENWIND_ESLINT_BIN, stands in for eslint, so each exit path is tested
# without a real lint run (and without npx, which a shell-less spawn cannot start on Windows).
PE_BIN="$(mktemp -d)"
fake_eslint() { printf '%s\n' "$1" >"$PE_BIN/eslint.js"; }
fake_eslint 'console.log("  1:1  error  no-undef"); process.exit(1);'
PE_TS="$PWD/.claude/_hooktest_postedit.ts"
echo "export const x = 1;" >"$PE_TS"
# pj <tool> <path>: build the JSON with printf; escaped quotes inside nested $(...) break on macOS bash 3.2.
pj() { printf '{"tool_name":"%s","tool_input":{"file_path":"%s"}}' "$1" "$2"; }
pe() { printf '%s' "$1" | OPENWIND_ESLINT_BIN="$PE_BIN/eslint.js" "$H/post-edit.sh" 2>&1; }
pe_rc() { printf '%s' "$1" | OPENWIND_ESLINT_BIN="$PE_BIN/eslint.js" "$H/post-edit.sh" >/dev/null 2>&1; echo $?; }
ck 2 "lint finding on an edited .ts blocks with exit 2" "$(pe_rc "$(pj Edit "$PE_TS")")"
ck 2 "lint finding on a written .ts blocks with exit 2" "$(pe_rc "$(pj Write "$PE_TS")")"
ck 0 "non-Write/Edit tool ignored" "$(pe_rc "$(pj Bash "$PE_TS")")"
ck 0 "non-TypeScript file not linted" "$(pe_rc "$(pj Write "$PWD/docs/x.md")")"
ck 0 "missing file not linted" "$(pe_rc "$(pj Write "$PWD/packages/db/does-not-exist.ts")")"
ck 0 "file outside every repo not governed" "$(pe_rc "$(pj Write /tmp/outside.ts)")"
fake_eslint 'process.exit(0);'
ck 0 "a clean lint passes" "$(pe_rc "$(pj Edit "$PE_TS")")"
[ -z "$(pe "$(pj Edit "$PE_TS")")" ]
ck 0 "a clean lint says nothing" $?
fake_eslint 'console.log("The file was not found in any of the provided project(s)"); process.exit(1);'
ck 0 "file outside every tsconfig project is not a lint finding" "$(pe_rc "$(pj Edit "$PE_TS")")"
fake_eslint 'console.error("Oops! Something went wrong! :("); process.exit(2);'
ck 0 "an eslint crash (exit 2) does not block the edit" "$(pe_rc "$(pj Edit "$PE_TS")")"
pe "$(pj Edit "$PE_TS")" | grep -q "eslint could not run"
ck 0 "an eslint crash is reported as not run, not as a lint finding" $?
fake_eslint 'process.kill(process.pid, "SIGKILL");'
pe "$(pj Edit "$PE_TS")" | grep -q "eslint did not finish"
ck 0 "an eslint run that dies is reported, not silently skipped" $?
ck 0 "an eslint run that dies does not block the edit" "$(pe_rc "$(pj Edit "$PE_TS")")"
grep -q 'spawnSync("npx"' "$H/post-edit.sh"
ck 1 "post-edit does not spawn npx (it cannot start without a shell on Windows)" $?
# The stub above bypasses ESLint's own resolution, so check the real one where ESLint is installed (ESLint 9 exports
# only some sub-paths; resolving eslint/bin/eslint.js directly fails and the hook would wrongly say "not installed").
if [ -f "$PWD/node_modules/eslint/package.json" ]; then
  printf '%s' "$(pj Edit "$PE_TS")" | "$H/post-edit.sh" 2>&1 | grep -q "is not installed here"
  ck 1 "the hook finds the installed ESLint without the test stub" $?
else
  echo "  skip  real ESLint resolution (node_modules/eslint is not installed here)"
fi
pe "$(pj Write "$PWD/packages/db/migrations/0099_x.sql")" | grep -q "isolation tests"
ck 0 "new migration .sql emits the isolation-test reminder" $?
pe "$(pj Edit "$PWD/packages/db/migrations/0099_x.sql")" | grep -q "isolation tests"
ck 1 "editing (not writing) a migration emits no reminder" $?
rm -rf "$PE_BIN" "$PE_TS"

echo "precompact-state:"
rm -f "$PLAN_JSON"
ck 0 "never blocks compaction" "$(hook precompact-state.sh '{}')"
printf '%s' '{}' | "$H/precompact-state.sh" | grep -q "No plan-lock"
ck 0 "reports a missing plan-lock" $?
mkdir -p ".claude/state/plan"
printf '{"approved":false,"acceptance_criteria":[{"id":"AC1","text":"keep me","done":false},{"id":"AC2","text":"finished","done":true}]}' >"$PLAN_JSON"
PC_OUT="$(printf '%s' '{}' | "$H/precompact-state.sh")"
printf '%s' "$PC_OUT" | grep -q "approved: NO"
ck 0 "reports an unapproved plan-lock" $?
printf '%s' "$PC_OUT" | grep -q "AC1: keep me"
ck 0 "lists an unmet criterion" $?
printf '%s' "$PC_OUT" | grep -q "AC2"
ck 1 "omits a finished criterion" $?
rm -f "$PLAN_JSON"

echo "check-contribution-guardrails.sh (isolation check, #762):"
GR_SCRIPT="$PWD/scripts/check-contribution-guardrails.sh"
# guardrails <files to add in one commit of a temp repo...> -> the script's exit code
guardrails() {
  local repo
  repo="$(mktemp -d)"
  (
    cd "$repo" || exit 99
    git init -q && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m base
    for f in "$@"; do mkdir -p "$(dirname "$f")" && echo "// x" >"$f"; done
    git add -A && git -c user.name=t -c user.email=t@t commit -q -m change
    PR_TITLE="" bash "$GR_SCRIPT" HEAD~1 >/dev/null 2>&1
  )
  local rc=$?
  rm -rf "$repo"
  echo "$rc"
}
ck 0 "colocated route unit test is not treated as a new route" "$(guardrails apps/api/src/routes/foo/bar.test.ts)"
# Paired with its unit test so only the isolation check can fail here.
ck 1 "new route file without an isolation test still fails" "$(guardrails apps/api/src/routes/foo/bar.ts apps/api/src/routes/foo/bar.test.ts)"

echo "docs-only fast path (a diff of only week-log, changelog.d/ or general docs Markdown):"
rm -rf .claude/state
git reset -q -- "$TMP" 2>/dev/null || true
rm -f "$TMP"
gc() { printf '{"tool_name":"Bash","tool_input":{"command":"%s"}}' "$1" | "$H/commit-gate.sh" >/dev/null 2>&1; echo $?; }
printf '# t\n' >"$DOCTMP"
git add "$DOCTMP"
printf 'export const _d = 1;\n' >"$TMP"
git add "$TMP"
ck 2 "docs plus a code file is blocked" "$(gc 'git commit -m x')"
git reset -q -- "$TMP"
rm -f "$TMP"
ck 2 "docs-only is blocked when the same command stages more (git add && git commit)" "$(gc 'git add apps/x.ts && git commit -m x')"
ck 2 "docs-only is blocked on --amend" "$(gc 'git commit --amend --no-edit')"
git reset -q -- "$DOCTMP"
rm -f "$DOCTMP"
printf '# t\n' >.claude/_hooktest_tmp.md
git add .claude/_hooktest_tmp.md
ck 2 ".claude/ Markdown is not on the fast path" "$(gc 'git commit -m x')"
git reset -q -- .claude/_hooktest_tmp.md
rm -f .claude/_hooktest_tmp.md
ln -s ../.claude/hooks/commit-gate.sh "$DOCTMP"
git add "$DOCTMP"
ck 2 "a symlink named like a doc is not on the fast path" "$(gc 'git commit -m x')"
git reset -q -- "$DOCTMP"
rm -f "$DOCTMP"
printf '# t\n' >"$DOCTMP"
git add "$DOCTMP"
ck 2 "docs-only is blocked when the command swaps the index (GIT_INDEX_FILE)" "$(gc 'GIT_INDEX_FILE=/tmp/i git commit -m x')"
ck 2 "docs-only is blocked when a quoted shell stages more (sh -c)" "$(gc "sh -c 'git add apps/x.ts'; git commit -m x")"
ck 2 "docs-only is blocked when eval stages more" "$(gc "eval 'git add apps/x.ts'; git commit -m x")"
ck 2 "docs-only is blocked when an alias is defined for the commit" "$(gc 'git -c alias.ci=add commit -m x')"
ck 2 "docs-only is blocked when a command is chained after the commit" "$(gc 'git commit -m x && git push')"
printf 'export const _d = 1;\n' >"$TMP"
git add "$TMP"
rm -f "$TMP"
ck 2 "docs-only is blocked when staged code is absent from the working tree" "$(gc 'git commit -m x')"
git reset -q -- "$TMP"
printf 'x' >docs/_hooktest_img.png
git add docs/_hooktest_img.png
ck 2 "an image is not on the fast path" "$(gc 'git commit -m x')"
git reset -q -- docs/_hooktest_img.png
rm -f docs/_hooktest_img.png
# A quoted or commented heredoc marker must not hide a real commit: both stay blocked, as on main.
M3A=$(printf '{"tool_name":"Bash","tool_input":{"command":"echo \\"<<X\\"\\ngit commit -m y\\nX"}}' | "$H/commit-gate.sh" >/dev/null 2>&1; echo $?)
ck 2 "a quoted heredoc marker does not hide a commit" "$M3A"
M3B=$(printf '{"tool_name":"Bash","tool_input":{"command":"true # <<X\\ngit commit -m y\\nX"}}' | "$H/commit-gate.sh" >/dev/null 2>&1; echo $?)
ck 2 "a commented heredoc marker does not hide a commit" "$M3B"
# The allow-case runs in a clean throwaway worktree with this checkout's hooks, so a dirty working tree
# here cannot skip it.
FP_WT="$(mktemp -d)/ow-hooktest-fastpath"
if git worktree add -q --detach "$FP_WT" HEAD >/dev/null 2>&1; then
  ORIG="$PWD"
  fp() { (cd "$FP_WT" && CLAUDE_PROJECT_DIR="$ORIG" bash "$ORIG/$H/commit-gate.sh" >/dev/null 2>&1 <<<"$1"; echo $?); }
  printf '# t\n' >"$FP_WT/docs/_hooktest_tmp.md"
  git -C "$FP_WT" add docs/_hooktest_tmp.md
  ck 0 "docs-only diff commits with no plan, review or marker" "$(fp '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}')"
  ck 0 "docs-only diff commits through a leading cd" "$(fp '{"tool_name":"Bash","tool_input":{"command":"cd . && git commit -m x"}}')"
  ck 2 "a second command on the next line leaves the fast path" "$(fp '{"tool_name":"Bash","tool_input":{"command":"git commit -m x\ngit push"}}')"
  ck 2 "a message with a command substitution leaves the fast path" "$(fp '{"tool_name":"Bash","tool_input":{"command":"git commit -m \"$(cat f)\""}}')"
  ck 2 "an abbreviated --amend leaves the fast path" "$(fp '{"tool_name":"Bash","tool_input":{"command":"git commit --amen -m x"}}')"
  ck 2 "a quoted --amend leaves the fast path" "$(fp '{"tool_name":"Bash","tool_input":{"command":"git commit \u0027--amend\u0027 -m x"}}')"
  ck 2 "a plain --amend leaves the fast path" "$(fp '{"tool_name":"Bash","tool_input":{"command":"git commit --amend -m x"}}')"
  git -C "$FP_WT" reset -q -- docs/_hooktest_tmp.md
  rm -f "$FP_WT/docs/_hooktest_tmp.md"
  # Which docs are on the fast path: the week-log, changelog fragments and general docs. Specs, ADRs, the
  # tracker and review findings keep the full gate. One staged file per case.
  mkdir -p "$FP_WT/changelog.d" "$FP_WT/docs/tracker/week-log" "$FP_WT/docs/specs" "$FP_WT/docs/decisions" "$FP_WT/docs/reviews"
  for p in changelog.d/_hooktest_tmp.md docs/tracker/week-log/_hooktest_tmp.md docs/runbooks/_hooktest_tmp.md \
    docs/specs/_hooktest_tmp.md docs/decisions/_hooktest_tmp.md docs/tracker/_hooktest_tmp.md docs/reviews/_hooktest_tmp.md; do
    mkdir -p "$FP_WT/$(dirname "$p")"
    printf '# t\n' >"$FP_WT/$p"
    git -C "$FP_WT" add "$p"
    case "$p" in
      changelog.d/* | docs/tracker/week-log/* | docs/runbooks/*) want=0 ;;
      *) want=2 ;;
    esac
    ck "$want" "path rule: $p ($([ "$want" = 0 ] && echo fast path || echo full gate))" "$(fp '{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}')"
    git -C "$FP_WT" reset -q -- "$p"
    rm -f "$FP_WT/$p"
  done
  # A merge is judged like any other commit, by everything it brings in or resolves (#1488). The commits are made
  # on the throwaway worktree's detached HEAD, so no branch is left behind.
  gq() { git -C "$FP_WT" -c core.hooksPath=/dev/null -c user.name=hooktest -c user.email=hooktest@example.invalid "$@"; }
  MN=0
  # mk_merge <incoming path>...: main-like side adds the given files, the branch side adds a docs file, then
  # merge without committing, as `git merge main` does on a docs branch.
  mk_merge() {
    MN=$((MN + 1))
    local base inc f
    base=$(git -C "$FP_WT" rev-parse HEAD)
    for f in "$@"; do
      mkdir -p "$FP_WT/$(dirname "$f")"
      printf 'incoming\n' >"$FP_WT/$f"
      git -C "$FP_WT" add "$f"
    done
    gq commit -q -m incoming
    inc=$(git -C "$FP_WT" rev-parse HEAD)
    gq checkout -q --detach "$base"
    mkdir -p "$FP_WT/docs/runbooks"
    printf 'branch side\n' >"$FP_WT/docs/runbooks/_hooktest_branch_$MN.md"
    git -C "$FP_WT" add "docs/runbooks/_hooktest_branch_$MN.md"
    gq commit -q -m branch
    gq merge -q --no-commit --no-ff "$inc" >/dev/null 2>&1 || true
  }
  merge_done() { gq merge --abort >/dev/null 2>&1 || true; }
  MERGE_CMD='{"tool_name":"Bash","tool_input":{"command":"git commit -m x"}}'
  mk_merge docs/runbooks/_hooktest_in.md
  ck 0 "a merge that brings in only fast-path docs commits with no plan, review or marker" "$(fp "$MERGE_CMD")"
  merge_done
  mk_merge docs/runbooks/_hooktest_in.md scripts/_hooktest_in.sh
  ck 2 "a merge that also brings in a script takes the full gate" "$(fp "$MERGE_CMD")"
  merge_done
  mk_merge docs/runbooks/_hooktest_in.md _hooktest_root.md
  ck 2 "a merge that also brings in a root file takes the full gate" "$(fp "$MERGE_CMD")"
  merge_done
  mk_merge docs/specs/_hooktest_in.md
  ck 2 "a merge that brings in a spec takes the full gate" "$(fp "$MERGE_CMD")"
  merge_done
  mk_merge docs/runbooks/_hooktest_in.md
  ck 2 "a merge commit with --amend takes the full gate" "$(fp '{"tool_name":"Bash","tool_input":{"command":"git commit --amend -m x"}}')"
  merge_done
  # The case that started it: both sides add the same doc, and the person resolves the conflict.
  MN=$((MN + 1))
  base=$(git -C "$FP_WT" rev-parse HEAD)
  mkdir -p "$FP_WT/docs/runbooks"
  printf 'incoming\n' >"$FP_WT/docs/runbooks/_hooktest_conflict.md"
  git -C "$FP_WT" add docs/runbooks/_hooktest_conflict.md
  gq commit -q -m incoming
  inc=$(git -C "$FP_WT" rev-parse HEAD)
  gq checkout -q --detach "$base"
  printf 'branch side\n' >"$FP_WT/docs/runbooks/_hooktest_conflict.md"
  git -C "$FP_WT" add docs/runbooks/_hooktest_conflict.md
  gq commit -q -m branch
  gq merge -q --no-commit --no-ff "$inc" >/dev/null 2>&1 || true
  printf 'resolved\n' >"$FP_WT/docs/runbooks/_hooktest_conflict.md"
  git -C "$FP_WT" add docs/runbooks/_hooktest_conflict.md
  ck 0 "a merge whose only conflict is a resolved doc commits on the fast path" "$(fp "$MERGE_CMD")"
  merge_done
  git worktree remove --force "$FP_WT" >/dev/null 2>&1
else
  echo "  skip  fast-path ALLOW assertions (could not create a test worktree in this environment)"
fi
rmdir "$(dirname "$FP_WT")" 2>/dev/null
git reset -q -- "$DOCTMP"
rm -f "$DOCTMP"

echo ""
echo "RESULT: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
