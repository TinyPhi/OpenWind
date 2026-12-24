# Git Conventions — OpenWind Platform

---

## Branch naming

```
feat/PLAT-123-add-module-registry
fix/PLAT-456-sla-timer-not-cancelling
chore/PLAT-789-upgrade-drizzle
docs/PLAT-012-adr-002-workflow-engine
test/PLAT-345-isolation-tests-audit-log
```

---

## Commit messages (Conventional Commits)

```
feat(db): add module_registry table and seed runner
feat(helpdesk): seed ticket workflow and sla automation
fix(workflow-engine): cancel sla timer on terminal transition
test(db): add rls tests for module-seeded entity types
chore(deps): upgrade hono to 4.x
docs(docs): record decision on field validation strategy
```

Scope = the package or area changed. Message describes the effect, not the mechanism.

Write the message with `-m "…"` (one `-m` per paragraph) or `-F <file>`, not `-m "$(cat <<EOF …)"`. The
docs-only fast path (`.claude/README.md`) takes only a plain command, so a command substitution sends a
docs commit through the full gate. Keep body lines under 150 characters.

**commitlint enforces this on every commit in a PR** (`commitlint.config.ts`, the "Validate commit
messages" check). A header that fails blocks `CI complete`:

- **Scope must be in the list**: the packages (`entity-engine`, `workflow-engine`,
  `automation-engine`, `connector-sdk`, `plugin-sdk`, `auth`, `notifications`, `files`, `audit`,
  `ai`, `db`, `ui`, `config`, `logger`), the apps (`api`, `worker`, `admin-ui`, `portal`), the
  modules (`crm`, `helpdesk`, `hrms`, `reimbursements`, `projects`, `invoicing`, `procurement`) and
  `deps`, `deps-dev` (Dependabot's scope for devDependency updates; use `deps` yourself), `ci`, `docs`, `dx`,
  `security`, `perf`. There is no `adr`, `workflow`, `modules` or `isolation`: an ADR change is `docs(docs)`.
- **Type** is one of `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `chore`, `ci`, `revert`,
  `security`.
- **Subject** is lower-case, and the whole header is at most 100 characters.
- **Body lines** are at most 150 characters.

A published commit cannot be reworded without a force-push, so check the header before the first
push.

---

## PR title escape tokens (contribution guardrails)

CI's "Contribution guardrails" workflow (`scripts/check-contribution-guardrails.sh`) requires
source changes to ship with tests, and new tables/routes to ship isolation tests. A genuinely
exempt change (e.g. re-landing already-tested content, a docs/config-only diff, a comment-only
suppression) is waived by putting one of these tokens in the **PR title**, with a one-line reason
after it:

```
[skip-tests-check]
[skip-isolation-check]
```

Two failure modes have caused repeat CI failures on otherwise-correct usage:

- **The token match is a literal, case-sensitive `grep`.** `[Skip-Tests-Check]`,
  `[SKIP-TESTS-CHECK]`, or `(skip-tests-check)` do **not** match — write it exactly as shown
  above, lowercase, square brackets.
- **Editing an already-open PR's title does not re-trigger the check.** The workflow fires on
  `pull_request: [opened, synchronize, reopened]` — not `edited` (and editing `.github/workflows/`
  is off-limits per this file's parent — never "fix" this by adding `edited` to the trigger
  yourself). If you add the token to an existing PR's title, the stale run will still show
  failed; either push a new commit (`synchronize`) or `gh pr close <n> && gh pr reopen <n>` to
  force a fresh event that picks up the new title.

**Check this before running `gh pr create`, not after CI fails on it.** If `git diff` for your
branch touches no `*.test.*`/`*.spec.*`/`tests/**` file, the tests-with-code check _will_ fail —
that's not a maybe. Decide right then whether the change is genuinely test-exempt (pure
presentational refactor of an already-untested file, docs-only, comment-only suppression) and
put `[skip-tests-check]` in the **initial** PR title. Reaching for the token reactively, after
watching the job fail, means a second round-trip (edit title, close/reopen) that a 10-second check
upfront avoids entirely. This has already happened twice on this project — the token being
correct-when-eventually-applied is not the same as remembering to apply it before opening the PR.

---

## Parallel agent worktrees

When running multiple agents simultaneously against this codebase, each agent needs
its own git worktree to avoid conflicting writes:

```bash
# Create a worktree for a specific fix branch
git worktree add ../openwind-fix-121 fix/PLAT-121-rls-role

# List active worktrees
git worktree list

# Remove when done
git worktree remove ../openwind-fix-121
```

**Naming convention:** `../openwind-<type>-<issue>` for issue-driven work,
`../openwind-<agent-name>` for open-ended agent sessions.

Each agent reads and writes only its own worktree. Write status back to
`PROGRESS.md` in the main worktree so the verifier has a unified view.

---

## PR checklist

- [ ] **Before opening**: does the diff touch any `*.test.*`/`*.spec.*`/`tests/**` file? If not,
      either add one or put `[skip-tests-check]` (exact case, see above) in the PR title
      **now** — don't wait for the guardrails job to fail and tell you.
- [ ] Tests included (coverage does not drop)
- [ ] Isolation tests added/updated if new tables or routes added
- [ ] ADR updated or created for significant architectural decisions
- [ ] Changelog fragment in `changelog.d/` for user-facing changes (not an edit to `CHANGELOG.md`)
- [ ] No `any` types introduced
- [ ] No direct `process.env` reads introduced
- [ ] RLS policy on all new tenant-scoped tables
- [ ] Explicit `WHERE tenant_id = ?` filter in every engine query touching the new table
- [ ] Analytics annotation on every new `CREATE TABLE`
      (`-- analytics: excluded (reason)` or `-- analytics: included(col1,col2,...)`)
- [ ] `/ultrareview` passed before merge
- [ ] `/security-review` passed if PR touches auth, new tables, routes, file access, or secrets
