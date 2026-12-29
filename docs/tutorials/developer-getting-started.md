# Developer getting started

**For:** an engineer new to the OpenWind codebase.
**Time:** about an hour, most of it the first start-up.
**You end with:** the stack running on your machine, a working picture of how the repository is laid out, the
commands you will run all day, and the steps from a change to a merged pull request.

## 1. Start the stack

You need Docker running (OrbStack or Docker Desktop on macOS, Docker Engine on Linux). Nothing else for the first run.

```bash
git clone https://github.com/TinyPhi/OpenWind.git
cd OpenWind
./setup.sh          # Windows: setup.bat
```

It takes three to five minutes. It starts Zitadel (the identity provider) in a sibling folder `../zitadel/`, creates
the OpenWind database and users, and starts the API and the UI. When it finishes it prints the addresses and logins.

- App: `http://localhost:3001`, sign in as `owAdmin` (the printed password). Known issue: admin logins such as `owAdmin`
  can be signed out right after signing in on a fresh stack ([#1391](https://github.com/TinyPhi/OpenWind/issues/1391));
  sign in as `owUser` to look around until it is fixed.
- Zitadel console: `http://localhost:8080/ui/console`.
- API: `http://localhost:3002`, bound to your machine only. Its OpenAPI document is at `/openapi.json`.

To stop it and keep your data: `pnpm dev:down`. To start over from nothing: `pnpm dev:reset` (it asks you to type
`reset`, and wipes **both** the OpenWind and the Zitadel volumes; wiping only one side breaks sign-in). Then
`./setup.sh` again.

Which account is which: [Accounts and sign-ins](accounts-and-sign-ins.md).

Now install the workspace for the commands that run on your machine (tests, hot reload). You need Node 22 or newer and
pnpm 11.13.1 or newer; `corepack enable` gives you the right pnpm.

```bash
pnpm install --frozen-lockfile
```

## 2. Look around the running app

Sign in as `owAdmin`. A brand-new organisation has the module catalogue but no workflows. Open **Templates** in the
sidebar and copy the **Helpdesk** template: that installs a `ticket` record type, a four-state workflow and an
automation rule into your organisation. Then open **Records**, open the Helpdesk board, and create a ticket.

Take ten minutes to move a ticket between states and read its History tab. That is the product in miniature: a record
type, a workflow over it, and rules that react to events.

## 3. The map

```
apps/
  api/           Hono API server
  worker/        BullMQ workers: outbox, automations, SLA clocks, schedules, notifications, scans
  admin-ui/      The single web app (Refine + shadcn/ui); what you see changes with your role
packages/
  db/            Drizzle schema and migrations      entity-engine/ workflow-engine/ automation-engine/
  auth/          Zitadel sign-in and roles          config/  logger/  audit/  redis/  secrets/ ...
modules/         Seed SQL per business module (helpdesk, crm, hrms, ...)
tests/ and apps/*/tests/   Isolation and end-to-end tests
```

Three ideas carry most of the weight:

1. **Three engines.** The **Entity Engine** stores typed records. The **Workflow Engine** is the state machine over
   them (transitions, who may make them, SLA clocks, an append-only event log). The **Automation Engine** runs
   event, condition, action rules. Every business feature is a configuration of these three.
2. **A module is configuration, not code.** `modules/<name>/seed/*.sql` holds INSERT statements that install a record
   type, a workflow, rules and view settings into a tenant. There is **no domain TypeScript** in `modules/` (ADR-004).
   If a change seems to need TypeScript there, you are missing an engine feature: stop and ask.
3. **Tenants are isolated in the database.** Every tenant table has row-level security and every query also filters
   on `tenant_id`. Application traffic connects as `app_user`, which RLS applies to; migrations use a separate role.
   An action on another tenant's record answers 404, never 403, so existence does not leak.

The packages depend on each other in one direction only. The rule, enforced by ESLint in CI, is in
[CLAUDE.md](../../CLAUDE.md) ("Dependency rule"). To see what a file affects before you change it:

```bash
pnpm dep:impact -- 'packages/entity-engine/src/validate'
```

(A stale `dist/` can make it under-report, so treat an empty result as inconclusive and grep as well.)

Before touching an area, open [docs/decisions/README.md](../decisions/README.md): its "Read when touching" table says
which decision records and specs apply. Architecture decision records (ADRs) are written and accepted by people; do not
draft one without claiming its number on the tracking issue first.

## 4. The inner loop

| You want to                    | Run                                                                          |
| ------------------------------ | ---------------------------------------------------------------------------- |
| Type-check everything          | `pnpm typecheck`                                                             |
| Lint (zero warnings allowed)   | `pnpm lint`                                                                  |
| Check formatting               | `pnpm format:check` (fix one file with `npx prettier --write <file>`)        |
| Run unit tests                 | `pnpm test`                                                                  |
| Run one test file              | `pnpm --filter @platform/api exec vitest run src/services/some-file.test.ts` |
| Run the tenant isolation tests | `pnpm test:isolation` (needs Postgres and Redis running, see below)          |
| Run end-to-end API tests       | `pnpm test:e2e` (needs the whole stack)                                      |

Package names are `@platform/api`, `@platform/worker`, `@platform/admin-ui`, `@platform/db` and so on.

**The four that must pass before a change is done:** `pnpm typecheck`, `pnpm lint`, `pnpm test`,
`pnpm test:isolation`.

**Database tests need their own database.** The test suites expect their own credentials and a current schema, and a
long-lived dev database drifts. Make a throwaway one next to the running stack, as
[local-setup](../local-setup.md) ("Running DB-backed tests locally") describes: create a database, point
`DATABASE_URL` at it, run `pnpm db:migrate`, then run the tests. Use a fresh one if you run the isolation tests right
after the unit tests. A running `ow-worker` shares Redis with the test suite and can steal test jobs, so stop it while
you test.

**Seeing your change run.**

- The UI container mounts the admin-ui source, so UI edits show on reload.
- The API and the worker do **not** hot-reload in the containers, and `modules/` is copied into their images. After
  changing backend code or seed SQL, rebuild: `docker compose up -d --build ow-backend ow-worker`.
- For a tight loop on the host, `pnpm dev` runs the packages in watch mode. See local-setup, "Day-to-day commands".
- After editing `docker-compose` environment or `.env.local`, `docker compose restart` does **not** re-read them. Use
  `docker compose up -d --force-recreate <service>`.

Try it: [Your first change](developer-first-change.md) walks one small, safe change from edit to green tests.

## 5. From a change to a merged pull request

1. **Find or file an issue.** Anything beyond a trivial fix has one. On a `good first issue` or `help wanted` issue,
   comment `/take` and a bot assigns it to you.
2. **Branch from `main`**, named `type/PLAT-<issue>-short-description`, for example `fix/PLAT-456-sla-timer`. Types are
   `feat`, `fix`, `chore`, `docs`, `test`. Do not stack branches on each other.
3. **Commit with Conventional Commits.** `type(scope): subject`, for example
   `fix(workflow-engine): cancel sla timer on terminal transition`.
   - The **scope must be on the allowed list**: the packages (`entity-engine`, `workflow-engine`, `automation-engine`,
     `connector-sdk`, `plugin-sdk`, `auth`, `notifications`, `files`, `audit`, `ai`, `db`, `ui`, `config`, `logger`),
     the apps (`api`, `worker`, `admin-ui`, `portal`), the modules (`crm`, `helpdesk`, `hrms`, `reimbursements`,
     `projects`, `invoicing`, `procurement`) and `deps`, `ci`, `docs`, `dx`, `security`, `perf`. There is no `adr`,
     `workflow`, `modules` or `teams`: a decision-record change is `docs(docs)`.
   - The subject is lower-case and the whole header at most 100 characters; body lines at most 150.
   - A commit hook checks this on your machine; CI checks it again on every commit in the PR.
4. **Open the pull request.** Before you do, check whether your diff touches a test file (`*.test.*`, `*.spec.*` or
   anything under `tests/`). If it touches none and the change genuinely needs none (documentation only, for example),
   put `[skip-tests-check]` in the **title**, exactly like that, lower-case, with square brackets. A change that adds a
   table or a route also needs an isolation test, or `[skip-isolation-check]` with a reason. Editing a title after the
   PR is open does not re-run the check: push a new commit.
5. **Wait for CI and review.** CI runs commit-message lint, lint and format, type-check and build, three shards of unit
   tests, tenant isolation, dependency and security scans, and a final "CI complete". Merging needs that to be green and
   an approving review. A bot asks first-time contributors to sign the CLA.
6. **Update the docs the change touches**: a changelog fragment in `changelog.d/` for anything a user will notice (see `changelog.d/README.md`), the relevant spec or
   guide, and the week-log under `docs/tracker/week-log/` if you are on the core team.

Things that are never done without the owner: writing or editing an ADR, parallel approval (issue #65), the schema
cache and `redis.keys()` fix, and changes under `.github/workflows/`. A change to the automation engine also needs a
security review.

If you use Claude Code in this repository, hooks add a plan, review and ship routine on top of the above. They are
documented in [.claude/README.md](../../.claude/README.md) and are not needed for ordinary contributions.

## 6. Eight things that catch new developers

| Symptom                                                 | What it is                                                                                                                |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Sign-in breaks after you wiped "just the database"      | OpenWind and Zitadel keep matching client secrets. Reset both with `pnpm dev:reset`.                                      |
| Every request returns 401 after a successful login      | A stale `ZITADEL_AUDIENCE`. See local-setup, Troubleshooting.                                                             |
| The UI is blank and `/api/...` returns the HTML page    | The proxy target is missing; see local-setup, Troubleshooting.                                                            |
| Your edit to a seed file or the API has no effect       | The containers do not hot-reload. Rebuild `ow-backend` and `ow-worker`.                                                   |
| A seed change does not show on an existing organisation | Installing a module again is a no-op when it is already installed. Seed changes reach newly installed organisations only. |
| Database tests fail with a password or schema error     | Drift in a long-lived database. Use a fresh throwaway database.                                                           |
| File uploads stay pending or fail the scan              | Antivirus scanning is off locally by design (`SKIP_AV_SCAN=true`); an old `.env.local` may lack the line.                 |
| Dev connector credentials vanished after a restart      | OpenBao runs in dev mode locally and forgets everything when it restarts.                                                 |

Also, if you run a second checkout on the same machine, export the printed `COMPOSE_PROJECT_NAME` in each terminal
first, or Compose may act on the other checkout's volumes (local-setup, "Multiple checkouts on the same machine").

## Where to go next

- [Your first change](developer-first-change.md): a guided, safe edit.
- [docs/architecture-brief.md](../architecture-brief.md): the full design.
- [docs/local-setup.md](../local-setup.md): every command, service and troubleshooting entry.
- [CONTRIBUTING.md](../../CONTRIBUTING.md): the contribution rules in full.
