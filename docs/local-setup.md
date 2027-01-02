# OpenWind Setup Guide

This guide covers everything needed to run OpenWind locally for development and
to deploy it to a production server with HTTPS. Read the section that applies to
your goal.

**Architecture note:** Zitadel (the identity provider) is provisioned as a
**separate Docker Compose project** in a `../zitadel/` folder next to this repo
— not as a service inside this repo's `docker-compose.yml`. The `setup.sh` /
`setup.bat` script creates that folder, starts Zitadel in it, and connects the
two projects over a shared external Docker network (`openwind_zitadel`). Keep
this in mind whenever a command below targets "the zitadel compose project" —
it means `cd ../zitadel && docker compose ...`, not a `zitadel` service in this
repo's compose file (there isn't one).

---

## Table of contents

- [Local development](#local-development)
  - [Running DB-backed tests locally](#running-db-backed-tests-locally)
- [Adding users](#adding-users)
- [Production deployment (HTTPS)](#production-deployment-https)
  - [Production hardening checklist](deployment-hardening.md)
- [What setup does — step by step](#what-setup-does--step-by-step)
- [Services reference](#services-reference)
- [Choosing how people sign in (identity provider options)](identity-options.md)
- [Choosing how notification e-mail is sent](email-options.md)
- [Choosing where secrets live (with or without OpenBao)](secrets-options.md)
- [Environment variables reference](#environment-variables-reference)
- [Database operations](#database-operations)
- [Troubleshooting](#troubleshooting)

---

## Local development

### Prerequisites

**Single requirement: Docker Desktop (must be running).** No Node.js, no pnpm,
no other tooling — the one-time setup itself runs entirely inside containers.

| Tool           | Minimum version | Install                            |
| -------------- | --------------- | ---------------------------------- |
| Docker Desktop | 24              | https://docs.docker.com/get-docker |

(Node 22 / pnpm 11+ are only needed if you want `pnpm dev` hot-reload outside
Docker — see [Day-to-day commands](#day-to-day-commands). The setup script
itself doesn't need them.)

### First-time setup

```bash
git clone <repo-url> openwind
cd openwind

setup.bat          # Windows — double-click it, or run from PowerShell/CMD
./setup.sh         # Linux / Mac
```

That's the entire setup — one command, nothing to configure first. It takes
3–5 minutes on first run and fully automates:

1. **Zitadel provisioning** — creates `../zitadel/` next to this repo with a
   generated `docker-compose.yml`, and starts the identity provider. A random
   `ZITADEL_MASTERKEY` and `ZITADEL_ADMIN_PASSWORD` are generated and saved to
   `.env.local` (re-running the script reuses them instead of regenerating).
2. **Bootstrap PAT generation** — a throwaway Node.js container logs into
   Zitadel headlessly (simulating the browser login form) and creates a
   Personal Access Token. The PAT is written to `../zitadel/output/pat.txt`, read
   into the bootstrap container's environment and deleted straight after; it
   expires four hours after it is made.
3. **OpenWind bootstrap** — runs database migrations, seeds dev data,
   configures the Zitadel OIDC app (project, roles, redirect URIs), and
   creates demo users. All resulting credentials are written to `.env.local`
   (gitignored).
4. **App start** — brings up `ow-backend` and `ow-frontend` with the freshly
   written credentials.

**When it finishes**, the script prints everything you need directly to the
terminal — no digging through `.env.local` required:

```
  =============================================
   Done!

   OpenWind:  http://localhost:3001
   Zitadel:   http://localhost:8080
  =============================================

   Zitadel admin (identity provider console):
     owZitadelAdmin@openwind.local / <generated password>

   OpenWind app:
     owAdmin / OpenWind1234!   (admin)
     owUser  / OpenWind1234!   (user)
```

Open `http://localhost:3001` and log in with `owAdmin` / `OpenWind1234!`.

### Multiple checkouts on the same machine

`setup.sh`/`setup.bat` derive a Docker Compose project name from this
checkout's **absolute path** and set it automatically for every command they
run — so a test clone, a coworker's fork, or any other checkout on the same
machine gets its own isolated Postgres/Redis/Zitadel volumes, never the
real dev environment's. The derived name is printed at the end of every run
(`This checkout's Docker Compose project: openwind-xxxxxxxx`).

This isolation only applies automatically **inside** `setup.sh`/`setup.bat`.
If you run bare `docker compose ...` commands yourself in a fresh terminal,
export the printed project name first — otherwise commands like `docker
compose down -v` fall back to the shared, non-isolated `openwind` project name
baked into `docker-compose.yml`:

```bash
export COMPOSE_PROJECT_NAME=openwind-xxxxxxxx   # value from the setup summary
```

The `../zitadel/` project has its own name (`zitadel-xxxxxxxx`) baked into its
generated `docker-compose.yml`, but an exported `COMPOSE_PROJECT_NAME` beats
that. In a terminal where you exported the OpenWind name, put
`env -u COMPOSE_PROJECT_NAME` in front of `docker compose` commands there, or use
another terminal.

Checkouts in the same parent folder share one `../zitadel/` folder, and it holds
what the last setup run wrote.

### Antivirus scanning (ClamAV) is off locally

ClamAV needs about 1.5 GB of RAM and a signature download, so the local stack does not start it:
`SKIP_AV_SCAN=true` (from `.env.example`) stores every upload as `unscanned`, which opens only while the
setting stays true (a database copied onto a server that scans gets those files refused). An existing `.env.local` from before
this change lacks the line, so scanning is on with no scanner: every upload fails its scan (5 tries over about
15 seconds, then `scan_failed`) and must be uploaded again once ClamAV runs, and the worker says so in its log at
start-up. Add `SKIP_AV_SCAN=true`, or start the scanner
with `docker compose --profile av up -d` and set `SKIP_AV_SCAN=false`. This is for your own machine only: any
server that prospects or customers sign in to must scan, and the API and worker log a warning at startup while
`SKIP_AV_SCAN=true`.

A database copied from a demo onto a server that scans carries files stored as `unscanned`, which that server
refuses. With ClamAV running and `SKIP_AV_SCAN=false`, queue a scan for a tenant's files with
`pnpm files:rescan --tenant <uuid> [--limit <n>]` (500 at a time by default; run it again until it says none
are left, and watch the worker's log: a file ends `clean` or `quarantined`). Never set those files to
`pending` by hand: no scan is queued, and the hourly cleanup deletes a `pending` file 24 hours after it last
changed. The command refuses a tenant that is deactivated, trial-expired or missing, because the worker skips
that tenant's scan jobs and the files would be deleted unscanned: reactivate it first. Stop it with Ctrl-C (it
finishes the file in hand). Each file's scan job is queued first, with a two-minute delay, and only then is the
file moved to `pending`, so even a hard kill (`kill -9`, out of memory, a reboot) leaves that file `unscanned`
and the next run picks it up: **after a hard kill, run the command again.** What a run cannot cover is a
file whose move to `pending` is held up by a database stall for more than two minutes and a kill right after
it; such a `pending` file has no job and is deleted 24 hours later.

Stage and production always scan. Stage is run exactly like production (`docker-compose.prod.yml`,
`NODE_ENV=production`), so the guards below cover it too: the production compose file takes ClamAV off
the profile, `pnpm --filter @platform/openbao-deploy check:prod-compose` fails if it is not in the stack, and the
API and worker refuse to start in production with `SKIP_AV_SCAN=true`.

### Resetting everything

```bash
pnpm dev:reset      # confirms, then wipes both volumes + .env.local
setup.bat   # or ./setup.sh                          # full setup again from scratch
```

`pnpm dev:reset` exists because `docker compose down` (keeps volumes) and
`docker compose down -v` (wipes them) are easy to confuse — picking the wrong
one either leaves stale containers around or silently deletes all local data.
It requires typing `reset` to confirm, then always wipes **both** volumes
together — if only the OpenWind side is wiped, the old Zitadel instance still
has the previous OIDC app/client secret, which no longer matches what the
fresh bootstrap will write to `.env.local`, and login breaks. Same problem in
reverse if only Zitadel is wiped.

It prints the two project names before it asks. It refuses, and deletes nothing,
unless both belong to this checkout: for example when `../zitadel/` was set up
last by another checkout, when this checkout's containers run under a different
name, or when `COMPOSE_PROJECT_NAME` is set to any name but the one setup derives for
this checkout. If you chose your own name, run the steps below yourself.

If you'd rather run the steps yourself, use the name setup printed (see above),
and check that the `name:` on the first line of `../zitadel/docker-compose.yml`
is this checkout's: it ends in the same letters and digits.

```bash
docker compose -p openwind-xxxxxxxx down -v                                # stop app containers, wipe their volumes
(cd ../zitadel && env -u COMPOSE_PROJECT_NAME docker compose down -v)      # wipe Zitadel's volume too
rm .env.local                                                              # remove generated credentials
```

### Day-to-day commands

```bash
pnpm dev                               # start API + frontend with hot reload (outside Docker)
docker compose up -d                   # start OpenWind's own services in Docker
pnpm dev:down                          # stop (data preserved) — alias for `docker compose down`
docker compose logs -f ow-backend      # tail API logs
docker compose restart ow-frontend     # restart one container
```

These only affect the containers defined in this repo's `docker-compose.yml`
(Postgres, Redis, API, frontend). Zitadel lives in the separate `../zitadel/`
compose project and keeps running independently — `docker compose down` here
does not touch it.

### Running DB-backed tests locally

`pnpm test` and `pnpm test:isolation` include suites that run against real Postgres. Two
things make them fail on a fresh checkout even when the code is fine:

- **Wrong database credentials.** If `DATABASE_URL` is unset, the vitest configs (`apps/api`,
  `apps/worker`, `packages/audit`) fall back to `platform:platform_test_password@…/platform_test`.
  Those are the CI service's credentials. The compose `ow-database` uses `platform_dev_password`
  (`docker-compose.yml`), so every DB-backed test fails with
  `28P01 password authentication failed for user "platform"`.
- **A shared test database drifts.** A long-lived `platform_test` picks up schema and rows
  from other branches, and that causes failures unrelated to your change.

The simplest way is `pnpm test:db`. It starts a Postgres and a Redis of its own on random ports, creates
the roles CI creates, migrates, runs every test with CI's settings and removes the containers. Nothing from
your shell, `.env` or `.env.local` reaches the tests (`OPENWIND_NO_ENV_FILE=1`). Narrow it with turbo arguments, then vitest ones after `--`:

```bash
pnpm test:db
pnpm test:db --filter=@platform/api -- erasure
```

To do the same by hand, run the suites against a fresh, fully migrated database:

```bash
DB=platform_test_$(date +%m%d%H%M)
docker exec ow-database psql -U platform -d platform -c "CREATE DATABASE $DB"

# Same shell for everything below. Change 5432 if you set POSTGRES_HOST_PORT.
export DATABASE_URL="postgresql://platform:platform_dev_password@localhost:5432/$DB"
pnpm db:migrate
pnpm test && pnpm test:isolation
```

`pnpm test` also runs each package's isolation tests. If you run `pnpm test:isolation` right
after it, create a second fresh database first. A few tests count rows or keys they wrote
themselves and assume they start from zero.

**Redis.** The `apps/api` and `apps/worker` suites use `REDIS_URL` if it is set, else
`redis://localhost:6379`, which is usually the dev stack's `ow-cache`. To keep test keys and jobs out
of it, start a disposable Redis on a free port, and set `REDIS_URL` in the same shell before the test
commands above:

```bash
docker run --rm -d --name ow-test-redis -p 127.0.0.1:6399:6379 redis:7-alpine
export REDIS_URL=redis://127.0.0.1:6399
```

`docker stop ow-test-redis` removes it when you're done.

Some isolation tests run `FLUSHDB` on `REDIS_URL`, so both suites refuse a `REDIS_URL` whose host is not
`localhost`, `127.0.0.1` or `[::1]` (#1466). If a Redis on another machine really is disposable, set
`ALLOW_REMOTE_TEST_REDIS=1` in the same shell. A run that includes a test under `tests/` also checks at the
start that Redis answers `PING`, and stops with `no Redis at <url>; start one or unset
REDIS_URL` if it does not. Over `rediss://` it only checks that the port accepts a connection. A run filtered to files under `src/` skips that check. `pnpm test:isolation` still checks first that
the dev stack's `postgres` and `redis` services are running.

**Advisory-lock integration test.** `packages/db/src/advisory-lock.integration.test.ts` is opt-in.
Set `ADVISORY_LOCK_TEST_URL` to a direct Postgres URL (port 5432, not PgBouncer) to run it. Point it
at PgBouncer instead to reproduce #752.

**Locked-transaction integration test.** `packages/db/src/locked-tenant-transaction.integration.test.ts`
runs whenever `DATABASE_URL` is set. To prove the lock holds under PgBouncer transaction pooling, set
`LOCKED_TX_TEST_URL` to the `app_user` PgBouncer URL (port 6432, database `platform`) and
`LOCKED_TX_ADMIN_URL` to a direct privileged URL for the same database, which the test needs to
create and drop its scratch table.

**Node version.** CI runs Node 22. On Node 25 and later, Node's own `localStorage` global
replaces jsdom's (`Cannot read properties of undefined (reading 'getItem')`). The `admin-ui`
vitest config passes `--no-webstorage` to its test workers on those versions (#1189), so
`pnpm test` works on any supported Node. If you run jsdom some other way on Node 25 or later and
see that error, use Node 22 or set `NODE_OPTIONS=--no-webstorage`.

**Clean up** throwaway databases when you're done:

```bash
docker exec ow-database psql -U platform -d platform -Atc \
  "select 'DROP DATABASE \"'||datname||'\";' from pg_database where datname like 'platform_test_%'" \
  | docker exec -i ow-database psql -U platform -d platform
```

---

## Adding users

OpenWind does not currently create users from its admin UI. An organisation administrator creates
each user in the Zitadel console first; after the user can sign in, OpenWind reads their identity
and access from Zitadel.

1. Sign in to the Zitadel console as an organisation administrator.
2. Switch to the organisation that matches the OpenWind tenant or sandbox the user should join.
   Creating the user in the wrong organisation will not give them access to the intended tenant.
3. Open **Users**, choose **New**, and enter the user's first name, last name, and email address.
4. Choose the email-verification behavior:
   - Select **Email verified** (sometimes shown as **Already verified**) when the address is already
     trusted and the user should not complete email or OTP verification on first sign-in.
   - Leave it unselected when Zitadel should send the user a verification code.
5. Save the user, then configure the sign-in method required by your organisation's policy. This
   might be an initial password, an invitation, or a password-reset link sent by Zitadel.
6. If the deployment requires explicit application access, give the user the appropriate OpenWind
   project grant or role.
7. Send the user the organisation's OpenWind login link. After their first successful sign-in,
   they appear in OpenWind with the access supplied by Zitadel.

The console URL, project name, roles, and sign-in policy depend on the deployment. Do not copy
credentials or environment-specific values from another environment when following this procedure.

Creating users directly from the OpenWind admin UI would require a separate integration with the
Zitadel management API and is not part of the current workflow.

---

## Production deployment (HTTPS)

The local `setup.sh` / `setup.bat` flow and bare `docker compose` commands in this guide are for
development only. Do not use them for a public deployment: the base Compose file enables
development defaults and the development OpenBao container.

For production, follow the [OpenBao production runbook](runbooks/openbao-secrets.md). It uses
`.env.production.example` and always starts OpenWind with both Compose files:

```bash
source scripts/release-env.sh   # names the images by version
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

Never drop `-f docker-compose.prod.yml` during setup, updates, rollback, or recovery. The override
sets `NODE_ENV=production`, disables development OpenBao, and enables the production secret-loading
path. Deployments using another orchestrator must provide the same environment contract explicitly.

Before exposing the deployment, complete the [production hardening checklist](deployment-hardening.md),
including TLS/HSTS, trusted-proxy configuration, encrypted storage, backups, production OpenBao,
and verification that both the API and worker see `NODE_ENV=production`.

---

## What setup does — step by step

Understanding each step helps when something goes wrong. This is what
`setup.sh` / `setup.bat` actually run, in order:

| Step                    | What it does                                                                                                                                                              | Why                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Zitadel provisioning | Writes `../zitadel/docker-compose.yml` from a template, generates `ZITADEL_MASTERKEY` + admin password, starts Zitadel                                                    | Identity provider needs to exist and be healthy before anything else can register against it                                                                                               |
| 2. PAT generation       | Runs `scripts/gen-pat.mjs` in a throwaway container — automates the Zitadel login-form flow, creates a machine user, grants it `IAM_OWNER`, mints a Personal Access Token | Gives the bootstrap step a real admin-level token without a manual browser step                                                                                                            |
| 3. Infra start          | `docker compose up -d postgres pgbouncer redis`                                                                                                                           | Bootstrap needs the database and cache reachable                                                                                                                                           |
| 4. Bootstrap            | Runs `scripts/bootstrap.ts` inside the `bootstrap` container with `ZITADEL_SETUP_PAT` injected                                                                            | Applies migrations, configures the Zitadel OIDC app (project, roles, redirect URIs, introspection service account), seeds demo data and demo users, writes all credentials to `.env.local` |
| 5. App start            | `docker compose up -d --force-recreate ow-backend ow-frontend`                                                                                                            | Picks up the credentials bootstrap just wrote                                                                                                                                              |
| 6. Summary              | Prints Zitadel URL + admin login, OpenWind URL + demo logins                                                                                                              | Everything needed to log in, with nothing left to look up manually                                                                                                                         |

Bootstrap itself (step 4) is idempotent — safe to re-run against an existing
Zitadel/DB; it looks up existing projects/apps/users by name before creating
new ones.

---

## Services reference

### This repo's containers (`docker-compose.yml`)

| Container       | Internal port | Host port | URL                                                                                                                                                                   |
| --------------- | ------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ow-database     | 5432          | 5432      | `localhost:5432` (host-mode `pnpm db:migrate` only)                                                                                                                   |
| ow-pgbouncer    | 5432          | 6432      | `localhost:6432`                                                                                                                                                      |
| ow-cache        | 6379          | 6379      | `redis://localhost:6379` (host-mode `pnpm test`/`pnpm dev` only)                                                                                                      |
| ow-backend      | 3000          | —         | Internal only (proxied)                                                                                                                                               |
| ow-frontend     | 3001          | 3001      | `http://localhost:3001`                                                                                                                                               |
| ow-worker       | —             | —         | No HTTP surface — outbox poller, automation execution, SLA/notification/retention jobs. Without it, BullMQ jobs queue but nothing consumes them                       |
| ow-clamav       | —             | —         | `profile: av`, not started by default. File-attachment malware scanning; local dev and demos run with `SKIP_AV_SCAN=true` instead. Stage and production always run it |
| ow-migrate      | —             | —         | One-shot: applies the migrations and syncs the module catalog; `ow-backend` and `ow-worker` wait for it                                                               |
| ow-bootstrap    | —             | —         | One-shot, `profile: bootstrap`                                                                                                                                        |
| ow-secrets      | 8200          | 8200      | `http://localhost:8200`                                                                                                                                               |
| ow-secrets-init | —             | —         | One-shot, initializes OpenBao (idempotent — see below)                                                                                                                |

**Corrected (was previously wrong here): there is no MinIO/`ow-storage` container.**
`packages/files` stores uploads on local disk (bind-mounted via
`FILES_STORAGE_PATH_HOST`, default `../openwind-files` — see the Backup section
below), not in an S3-compatible bucket. MinIO is present in `docker-compose.yml`
only as a fully commented-out block kept for reference (PR #340 replaced the
earlier S3/MinIO presigned-URL design with local-disk storage + async ClamAV
scanning) — it never starts, with or without a profile.

OpenBao starts automatically with `docker compose up -d` — no profile
required, unlike the optional services below.

**OpenBao** (`@platform/secrets` backing store) runs in `-dev` mode: an
in-memory, non-persistent secrets engine meant for local development only.
Its root token is the hardcoded `dev-root-token` (see `docker-compose.yml`).
Because storage is in-memory, **any** stop of the `openbao` container wipes
it — a plain restart (including `docker compose restart`, a Docker Desktop
restart or a reboot) as well as a recreate. After a restart the Transit engine
and key are gone until `ow-secrets-init` runs again on the next
`docker compose up -d`, and that run creates a **new** `platform-credentials`
key. Every Transit ciphertext made against the old key can no
longer be decrypted. That is expected in dev, never a bug to chase: re-enter
any dev connector credentials after a restart. (`local:` ciphertext does not
use OpenBao at all, so it survives; it is encrypted with a key published in
this repo, which is why production refuses it.)

**Dev vs production.** Everything in this section is for local development.
Production does not run this container: OpenWind connects to a separate,
persistent, TLS-protected OpenBao server, each service logs in with its own
AppRole, and secrets are read at container start. See
[ADR-023](decisions/ADR-023-openbao-secrets-manager.md) and the
[OpenBao secrets runbook](runbooks/openbao-secrets.md).

`ow-secrets-init` runs `bao secrets enable transit` on every `docker compose
up`. On a second or later run that engine is already enabled from the first
run, so the command exits non-zero — the init script tolerates that specific
failure and still exits `0` (idempotency fix, PR #178, follow-up to #128/#173).
**If you see a "transit engine already enabled" message in
`ow-secrets-init`'s logs, that's expected — not a failure to debug.**

### The Zitadel compose project (`../zitadel/docker-compose.yml`)

Separate project, created and started by `setup.sh`/`setup.bat` — not part of
this repo's `docker compose up -d`.

| Container     | Internal port | Host port | URL                                         |
| ------------- | ------------- | --------- | ------------------------------------------- |
| zitadel       | 8080          | 8080      | `http://localhost:8080`                     |
| zitadel-db    | 5432          | —         | Internal only                               |
| ow-zita-setup | —             | —         | One-shot, `profile: setup` (PAT generation) |

### Optional services (this repo)

Start with `docker compose --profile <name> up -d`:

| Profile         | Services                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| `notifications` | Novu API, worker, web UI, MongoDB                                                                       |
| `tools`         | MailHog (email trap port 8025), BullBoard (queue dashboard port 3099)                                   |
| `observability` | Prometheus (port 9090), Grafana (port 3005), Alertmanager (port 9093), OTel Collector (ports 4317/4318) |

### Image version pinning policy

Every non-core image in `docker-compose.yml` is pinned to a specific digest, not `:latest` —
a floating tag can silently change local-dev/CI behavior between one `docker compose up` and
the next with no corresponding commit to explain why something broke. Postgres and Redis were
already pinned to a tag (`postgres:16-alpine` / `redis:7-alpine`); the rest are pinned by digest
because most of these images don't publish a stable named version tag (`mailhog/mailhog` and
`deadly0/bull-board` have never published anything besides `:latest` on their registries).

**Bump policy: version bumps happen deliberately, in their own commit** — never silently
alongside an unrelated change. To bump one: `docker compose pull <service>`, resolve the new
digest with `docker inspect --format='{{index .RepoDigests 0}}' <image>:latest`, update the
`image:` line, and note why in the commit message.

**Known drift (not introduced by pinning, just made visible by it):** the three `novu-*` images
are not on a matched release line upstream — `novu-api`/`novu-worker`'s `:latest` were both built
2026-07-08, but `novu-web`'s hadn't moved since 2025-03-21 as of the pin date. Pinning captured
what was actually running rather than forcing an artificial sync; if Novu compatibility issues
ever surface, this is the first place to look.

### Upgrading Zitadel

The version is pinned in `scripts/zitadel-compose-template.yml` and `setup.sh` (currently v4.20.6).
New installs get it from there. An existing install keeps the compose file it generated, so upgrade it
by hand: change the `zitadel` image tag in `../zitadel/docker-compose.yml`, then
`docker compose up -d zitadel` in that project. The `start-from-init` command runs the migrations at
start; the data volume is kept, so take a database backup first (there is no documented rollback). With the
compose file `setup.sh` generates (container `zitadel-db`, user and database `zitadel`):

```bash
# backup, before the upgrade
docker exec zitadel-db pg_dump -U zitadel -Fc zitadel > zitadel-backup-$(date +%F).dump
# restore: stop Zitadel, put the old database aside, restore into a new one, start it again
docker stop zitadel
docker exec zitadel-db psql -U zitadel -d postgres -v ON_ERROR_STOP=1 \
  -c "ALTER DATABASE zitadel RENAME TO zitadel_before_restore" -c "CREATE DATABASE zitadel"
docker exec -i zitadel-db pg_restore -U zitadel -d zitadel --exit-on-error --single-transaction \
  < zitadel-backup-<date>.dump
docker start zitadel
```

Rehearsed on 2027-01-02 with v4.20.6. Do not use `pg_restore --clean` over the existing database: it ends
with errors on a real Zitadel database, so you cannot tell whether everything came back. Zitadel must run with the same master key as before. Drop
`zitadel_before_restore` once sign-in works. A volume snapshot of the database works as well.

Notes from the v4.15.1 to v4.20.6 move (tested 2026-12-09 on a throwaway instance, in place on the same
volume): the migrations ran, users and the service token survived, and duplicate-name (409) and
password-policy (400) replies were unchanged. Skip v4.18.0 (its setup step fails; use v4.19.0 or later).
From v4.20.0, outbound TLS refuses chains through the compromised eMudhra CAs, so an SMTP, identity
provider or webhook endpoint on one of those needs a new certificate. To check an endpoint:
`openssl s_client -connect <host>:<port> -showcerts </dev/null 2>/dev/null | grep -i emudhra`; any
line means a certificate in its chain was issued by eMudhra. Login V2 is not enabled here, so
the `ZITADEL_SESSION_COOKIE_SECRET` change for its device-code check does not apply until it is.

### Novu channel wiring (docs/specs/oncall-routing.md T29)

`dispatch_severity_notification` (packages/automation-engine) writes one in-app `notifications`
row per (channel, recipient) pair, tagged with `channel` — `email`, `sms`, `whatsapp`, or `call`
(migration `0105_notifications_severity_channel.sql`). Today only `email` has a working delivery
path: `apps/worker/src/notification-outbound-worker.ts`'s own header comment notes `sms`/
`whatsapp` are hardcoded `false` in its outbound payload pending the external provider contract
being settled — `call` has no delivery path at all yet. This is a known, tracked gap, not an
oversight: the per-channel `channel` column exists specifically so the outbound worker can branch
per-channel once each provider is wired, without another schema change.

When wiring a real provider, each channel needs its own Novu workflow (one Novu "workflow" =
templateId per channel, not one multi-step workflow covering all four — see
`packages/notifications/src/index.ts`'s header comment on why templates live in Novu, not
TypeScript) plus the provider's own credentials, configured as Novu integrations (Novu Web UI,
`http://localhost:2022` when the `notifications` profile is running) rather than platform env
vars for the credentials themselves. The platform-side env vars this repo owns are:

| Variable       | Purpose                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `NOVU_API_KEY` | Required only with `NOTIFICATION_PROVIDER=novu` ([e-mail options](email-options.md)). One key for every channel, not one per channel. |

No new platform env var is needed per-channel — SMS/WhatsApp/voice provider credentials (Twilio
Account SID/Auth Token, WhatsApp Business API token, etc.) are entered directly into Novu's own
integration store, not `.env`, so they're never in this repo's environment surface at all.

---

## Environment variables reference

All variables are validated by Zod in `packages/config/src/env.ts`. The app
refuses to start if any required variable is missing or malformed.

| Variable                                | Written by        | Purpose                                                                                                                                                               |
| --------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SKIP_AV_SCAN`                          | `.env.example`    | `true` locally: uploads are stored `unscanned` and ClamAV is not started. `false` plus `--profile av` to scan locally. Refused in production (the API will not start) |
| `DATABASE_URL`                          | `.env.example`    | App connection via PgBouncer (transaction mode, required for RLS)                                                                                                     |
| `MIGRATION_DATABASE_URL`                | `.env.example`    | Direct Postgres for DDL — bypasses PgBouncer                                                                                                                          |
| `DATABASE_DIRECT_URL`                   | `.env.example`    | Direct Postgres as `app_user` for advisory locks (#752)                                                                                                               |
| `DATABASE_LOCK_POOL_MAX`                | `.env.example`    | Direct lock pool size per process (default 5); counts toward `max_connections`                                                                                        |
| `ZITADEL_MASTERKEY`                     | `setup.sh`/`.ps1` | Zitadel's own encryption key — generated once, reused on re-run                                                                                                       |
| `ZITADEL_ADMIN_PASSWORD`                | `setup.sh`/`.ps1` | Password for `owZitadelAdmin@openwind.local` — generated once, reused on re-run                                                                                       |
| `ZITADEL_ISSUER`                        | bootstrap         | OIDC issuer URL — must match JWT `iss` claim exactly                                                                                                                  |
| `ZITADEL_AUDIENCE`                      | bootstrap         | Project ID — must match JWT `aud` claim                                                                                                                               |
| `ZITADEL_OIDC_CLIENT_ID`                | bootstrap         | Frontend OIDC client (public client, PKCE — no secret in normal operation)                                                                                            |
| `ZITADEL_OIDC_CLIENT_SECRET`            | bootstrap         | Empty for the frontend app (registered as a public/PKCE client)                                                                                                       |
| `ZITADEL_INTROSPECTION_CLIENT_ID`       | bootstrap         | Introspection API application (client id)                                                                                                                             |
| `ZITADEL_INTROSPECTION_CLIENT_SECRET`   | bootstrap         | Introspection API application (secret)                                                                                                                                |
| `ZITADEL_KEY_JSON`                      | bootstrap         | Base64 machine key for M2M API calls                                                                                                                                  |
| `VITE_ZITADEL_ISSUER`                   | bootstrap         | Same issuer, prefixed for Vite (browser-accessible)                                                                                                                   |
| `VITE_ZITADEL_OIDC_CLIENT_ID`           | bootstrap         | Same client ID for Vite                                                                                                                                               |
| `ANTHROPIC_API_KEY`                     | manual            | Optional — AI features only; unset disables AI (`AiNotConfiguredError`)                                                                                               |
| `TELEMETRY_ENABLED`                     | `.env.example`    | Flag to enable/disable OpenTelemetry and Prometheus collection                                                                                                        |
| `OTEL_EXPORTER_OTLP_ENDPOINT`           | `.env.example`    | HTTP endpoint for trace export (e.g., http://localhost:4318/v1/traces)                                                                                                |
| `OTEL_SERVICE_NAME`                     | `.env.example`    | Service name for distributed trace grouping                                                                                                                           |
| `SCHEDULE_TICK_INTERVAL_SECONDS`        | `.env.example`    | Temporal scheduler tick poll interval, seconds. Optional — defaults to 60.                                                                                            |
| `NOTIFY_WHATSAPP_ENABLED`               | `.env.example`    | WhatsApp ticket alerts (ADR-025). Defaults to `false`; production needs OpenBao.                                                                                      |
| `NOTIFY_BASE_URL`                       | `.env.example`    | NMS base URL, https only. Required when WhatsApp alerts are on.                                                                                                       |
| `NOTIFY_WHATSAPP_COOLDOWN_MINUTES`      | `.env.example`    | At most one alert per ticket in this window. Defaults to 15; 0 = no limit.                                                                                            |
| `NOTIFY_WHATSAPP_BUNDLE_WINDOW_SECONDS` | `.env.example`    | How long alerts to one person are collected. Defaults to 120; 0 = send right away.                                                                                    |
| `NOTIFY_WHATSAPP_BUNDLE_THRESHOLD`      | `.env.example`    | Alerts in one window that go out as one bundled message. Defaults to 5.                                                                                               |
| `NOTIFY_WHATSAPP_SEND_GAP_SECONDS`      | `.env.example`    | Seconds between two messages to the same phone. Defaults to 6.                                                                                                        |
| `NOTIFY_WHATSAPP_SUMMARY_CRON`          | `.env.example`    | When the ticket summary goes out, 5-field cron. Defaults to `0 10 * * 1`.                                                                                             |
| `NOTIFY_WHATSAPP_SUMMARY_TIMEZONE`      | `.env.example`    | IANA timezone for the summary cron. Defaults to `UTC`.                                                                                                                |
| `SCHEDULE_CATCH_UP_MAX`                 | `.env.example`    | Cap on missed fires executed in one catch-up run. Optional — defaults to 24.                                                                                          |
| `SCHEDULE_MIN_INTERVAL_MINUTES`         | `.env.example`    | Closest two fires of a schedule rule may be, minutes (1–1380). Optional — defaults to 60.                                                                             |
| `DEMO_PACKS_DIR`                        | manual            | Demo-pack directory for `demo:*`. Optional — defaults to `demo-packs`.                                                                                                |

**WhatsApp provider key (ADR-025).** There is no server-wide NMS key. With
`NOTIFY_WHATSAPP_ENABLED=true`, an organisation admin saves the organisation's NMS project key,
sender number and template mapping in Settings → Notifications. The key is encrypted with the
configured secrets provider (`SECRETS_PROVIDER`, tenant id as context) before it is stored in
`tenant_messaging_credentials`, and is never shown again. The dev OpenBao is in memory, so after
it restarts the saved key no longer decrypts: save it again. Production refuses
`NOTIFY_WHATSAPP_ENABLED=true` unless `SECRETS_PROVIDER=openbao`.

**WhatsApp communication policy.** The consent pop-up shows the built-in policy
(`DEFAULT_COMMUNICATION_POLICY` in `packages/notifications/src/whatsapp-tenant.ts`) unless the
organisation has its own in `tenants.config.communication_policy`. There is no screen or API for
setting it yet: an operator sets it with SQL, as a database owner (not `app_user`):

```sql
UPDATE tenants
SET config = jsonb_set(COALESCE(config, '{}'::jsonb), '{communication_policy}',
  jsonb_build_object('version', '3', 'text', 'The policy text your users agree to.'))
WHERE id = '<tenant-id>';
```

`version` is 1–32 characters and `text` at most 20,000; a value that does not fit is ignored and
the built-in policy shows. A new `version` asks every user again the next time they open OpenWind, and their
WhatsApp alerts stop until they agree. Change `text` and `version` together, in the same statement:
new text under the old version is never shown to anyone as a change, and a new version with the
old text asks everyone again for nothing.

**Why two database URLs?**
`app_user` connects via PgBouncer in transaction mode, which is required for
`SET LOCAL app.tenant_id` RLS scoping to work. `migration_user` bypasses
PgBouncer and connects directly because DDL (CREATE TABLE, ALTER) cannot run
inside PgBouncer transaction mode. The two users have different privileges:
`app_user` is subject to RLS and has DML only; `migration_user` owns the schema.

---

## Database operations

### Migrations

```bash
pnpm db:migrate        # apply all pending migrations
```

Migrations live in `packages/db/migrations/` as numbered SQL files. Each runs
in a transaction. The journal at `packages/db/migrations/meta/_journal.json`
controls which files run — Drizzle reads it to determine pending migrations.

### Module catalog

The `modules` table (the Templates page, and what `category = 'core'` auto-installs for new
tenants) is written only by the migration role. `pnpm db:migrate` (and the compose `bootstrap`
container, which runs it) syncs it from `packages/db/src/module-catalog.ts` after the migrations,
on every run: an idempotent upsert keyed on `slug` that refreshes name, description, version,
`is_system`, `min_plan` and `category`, and never touches `is_visible` (an admin setting, which
`app_user` may update through a column-scoped grant, migration 0159). The API role is read-only on
the table (ADR-005 Amendment 1, migration 0061), so after changing the catalog file, re-run the
migrations; restarting the API is not enough.

### Seeding

```bash
pnpm db:seed           # base tenant seed (idempotent)
pnpm seed:demo         # re-syncs the module catalog (needs MIGRATION_DATABASE_URL)
```

Both run automatically as part of setup. Safe to re-run — all inserts use
`ON CONFLICT DO NOTHING`.

### A demo instance on a laptop

After `./setup.sh` the app runs, but a platform admin still cannot create a sandbox: setup creates neither the
`platform_admin` role nor the service account that sandbox provisioning needs, and the platform-admin login asks for an
e-mailed one-time code, which on a laptop would need the whole notifications stack. One script covers all three:

```bash
pnpm demo:instance-standup [--zitadel ../zitadel] [--issuer http://localhost:8080] [--operator demo.operator]
```

It is idempotent and local only. It:

- creates the `platform_admin` role and an operator user holding it (the password is random and printed once, when the
  user is created);
- creates a narrow provisioning service account (`ow-provisioning`, instance-level `IAM_ORG_MANAGER` and nothing else,
  see [deployment-hardening](deployment-hardening.md)) and its JSON key;
- writes the key (`ZITADEL_PROVISIONING_KEY_JSON`, base64) and `PLATFORM_ADMIN_MFA_DEV_BYPASS=true` into the gitignored
  `.env.local`. The containers load that file (`env_file`), and so do the host `pnpm demo:*` commands, so one place
  serves both. No other line of the file changes.

It **refuses**, before it touches Docker, the network or a file, so it can never switch the MFA bypass on for a real
server (the config refuses that flag in production as well):

- unless **every Zitadel setting the stack uses** is on this machine or its Docker network (`localhost`, `127.0.0.1`,
  `::1`, the `zitadel` service name, `host.docker.internal`), and `--issuer` is the same origin as the stack's
  `ZITADEL_ISSUER`. The flag alone is not enough: a server can publish a Zitadel on `localhost` while its settings point
  the backend at a real one. It checks three ways: `.env.local`, `.env` and the shell (Compose fills `${ZITADEL_URL}`
  for the backend from the shell and `.env`, not from `.env.local`); and, as the authority, what **Compose itself
  resolves** (`docker compose config --format json`, which needs a Docker Compose that supports that flag; tested with v5.5.0), including `NODE_ENV` and every
  Zitadel URL of every service. If that cannot be read, or has no `ow-backend`, it refuses rather than trusts. With no
  `.env.local` there is nothing to check, so it refuses too. `host.docker.internal` counts as local because on Docker
  Desktop and OrbStack, and on Linux with the `host-gateway` mapping, it is this machine as the containers see it;
- when `NODE_ENV=production` is set in the shell or in `.env.local`, or `COMPOSE_FILE` names a production compose file;
- when `DOCKER_HOST` or the current Docker context is not on this machine (the helper container would run elsewhere).

Run it from the OpenWind checkout that runs the stack. If you have pointed `ZITADEL_ISSUER` at a LAN address so a phone
can sign in, run the script first with the local values, then change it. It never prints the key, and it prints the
operator's password at once, when the operator is created, because a re-run will not show it again.

- **The key and the provisioning account.** If `ow-provisioning` already holds an instance role wider than
  `IAM_ORG_MANAGER`, it stops and says so rather than minting a key for it. A key already in `.env.local` is kept
  only while Zitadel still has it; otherwise a new one is minted. Other valid keys the account has are listed but never
  removed (the script cannot know whether another instance uses one); delete the ones you do not use in the Zitadel
  console, because they stay valid until 2030.
- **The operator** is looked up in the token's default organisation only. A user with the same name in another
  organisation is not seen, and a second one would be created.
- **The management token** comes from the same `ow-zita-setup` helper container that `setup.sh` uses. Like the one
  `setup.sh` makes, it is an owner-level token that expires four hours after it is made (it used to last until 2030);
  its file on disk is deleted straight after use.
- **`.env.local`** is replaced through a temporary file (written mode 600) and a rename, so the key is never briefly
  readable by others and a run that fails part-way leaves the file as it was. The file keeps the mode it had, so a
  container user that reads it through a bind mount still can. A symbolic link is refused (the rename would replace the
  link), and so is a file that changed while the script was running (it would be overwritten on the strength of a stale
  check). `.gitignore` covers `.env.local.*`, so a leftover `.tmp` cannot be committed by a stray `git add -A`. A line
  for the bypass or the key that was already there is replaced, not repeated, and a raw-JSON
  `ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY` line is removed because the config reads it before the base64 one.
- **Who reads the key now.** Every service that loads `.env.local` through `env_file` (the backend, the worker, the
  bootstrap container, and the Superset containers while `COMPOSE_PROFILES=reporting` is set) receives the provisioning
  key and the bypass flag; before, only the worker had the key and only the backend the flag. On a laptop that already
  keeps its other secrets in the same file this is a small step, but it is one: keep the reporting profile off if you do
  not use it, and never copy this `.env.local` to a server.
- **An override file from an earlier version.** This script used to write `docker-compose.override.yml` instead. If it
  finds one that begins with its marker line, it reads its key (so a key Zitadel still has is kept), writes
  `.env.local`, and then deletes it. One it did not write is left alone, but a compose override's `environment` beats
  `env_file`, so if it sets either name the script says so: remove those lines or the platform-admin login and sandbox
  creation will not work. A symbolic link there is refused.
- **After a run, recreate the services** (`docker compose up -d --force-recreate ow-backend ow-worker`, as the script
  prints): the containers read `.env.local` when they are created.

Then, in this order:

1. `export COMPOSE_PROJECT_NAME=<the name setup.sh printed>` and start the services **by name**:
   `docker compose up -d --force-recreate ow-backend ow-worker` (recreate, because the containers read `.env.local`
   when they are created and `setup.sh` has already started the backend). Never a bare `docker compose up -d`:
   `.env.local` sets `COMPOSE_PROFILES=reporting`, which would also start Superset.
2. Sign in at `<app>/platform-admin/login` as the operator and create a sandbox. For one that will receive a demo pack,
   untick **Include the standard business modules** and choose a trial length that outlasts the pilot.
3. Load the pack (see "Demo packs" below).

Things that trip people up:

- **Fixed container names.** `ow-database`, `ow-cache`, `ow-pgbouncer`, `ow-redis-cache` and `ow-secrets` are fixed, so
  a second OpenWind stack on the same machine clashes. Stop the other stack and `docker rename` its containers
  (`docker rename ow-database ow-database-old`); this keeps their data. Ports 5432, 6379, 8080 and 3001 must be free.
- **The worker.** `setup.sh` starts only `ow-backend` and `ow-frontend`. Sandbox provisioning, schedules and
  escalations need `ow-worker`.
- **Tests on the same machine.** A running `ow-worker` shares this machine's Redis and consumes jobs that the worker
  isolation tests queue, which breaks some of them. Stop it while running `pnpm test:isolation`.
- **A script that signs in without a browser** must request the `urn:zitadel:iam:user:resourceowner` scope, or the API
  cannot map the user's organisation to its tenant and shows an empty tenant.

### Demo packs (sandbox demos)

A demo pack is a directory of config SQL, a JSON data plan and personas that turns a sandbox
tenant into a believable, populated demo for one vertical. Packs live in the **gitignored**
`demo-packs/` directory at the repo root (override with `DEMO_PACKS_DIR`, relative paths are
workspace-relative) and hold synthetic data only. Packs are not part of this repository: they are sales
material, so keep yours in a private repository of your own and clone it into that folder. Format and
rules: [demo-packs](specs/demo-packs.md). To run a demo from start to finish (stack, sandbox, pack, personas,
rehearsal, reset between runs), follow the order in
[demo-packs-tasks](specs/demo-packs-tasks.md#documents-and-run-order); each step there names the document that
holds the detail.

```bash
pnpm demo:validate <pack-id>                              # schema, refs, lint — no database
pnpm demo:apply <pack-id> --tenant <sandbox-tenant-id>    # needs the stack's Postgres + Redis
pnpm demo:verify <pack-id> --tenant <sandbox-tenant-id>   # replays the pack's demo path, rolled back
  [--persona <id>=<zitadel-user-id> ...]                  # bind a persona to a specific account
  [--wipe]                                                # run the sandbox reset first (see below)
  [--grant-roles]                                         # give agent/admin personas their Zitadel role
```

- `apply` only ever targets a sandbox tenant. Create the sandbox in the platform-admin dashboard
  with **Include the standard business modules** unticked (`installCoreModules: false` in the API); the pack
  brings its own config. A sandbox made **without** a pack (the CLI path above) has an empty
  `installed_modules` list, so a dashboard Reset puts nothing back: run `demo:apply --wipe`, which runs the
  reset and applies the pack in one step. A sandbox created **with** a pack from the dashboard (below)
  re-applies it on Reset. Left ticked, the sandbox also gets the core modules and their
  sample records, which show up in the dashboard counts; a sandbox created that way can be cleaned by
  uninstalling those modules as its admin and then running `apply --wipe`.
- **Picking a pack in the dashboard** (ADR-022 Amendment 1, #1261). `ow-backend` and `ow-worker` mount the
  packs folder read-only at `/app/demo-packs` (`DEMO_PACKS_HOST_DIR`, default `./demo-packs` beside the compose
  file) and set `DEMO_PACKS_DIR` to match, so the platform-admin API can list packs (`GET /platform-admin/demo-packs`)
  and the worker can apply one. Creating a sandbox with a pack id applies it after the accounts exist, gives the
  pack's admin and agent people their roles, and records the pack and its version on the sandbox; a Reset then
  wipes the data and applies the same pack again. **A sandbox cannot be switched to a different pack**: a reset keeps
  its teams and settings, which the first pack's people are bound to, so the second pack would be refused after the
  wipe; the API and the worker refuse it first, with the data intact. Create a new sandbox with the other pack. A
  reset body of `{"pack": null}` forgets the recorded pack and resets without one (the way out when the pack is no
  longer installed), and a pack id can be given to a sandbox that has no pack and no teams. A pack
  that needs no standard modules requires the box to be unticked, and one that lists required modules requires it
  ticked: the API refuses the other combination. A pack that fails to validate, to apply, or to give a person their
  role fails the create (the sandbox is rolled back, nothing is left) or the reset (checked **before** anything is
  wiped, for a missing or invalid pack; a failure while applying leaves the sandbox wiped, so run the reset
  again). **Production has no packs mount**: `docker-compose.prod.yml` keeps only the files volume, so
  the list there is empty and a pack id is refused.
- It refuses a tenant that already has records of the pack's types. Re-run with `--wipe` (it runs
  the same job as the dashboard's Reset, then applies), or press Reset in the dashboard first.
  `--wipe` is refused for a sandbox with core modules installed, because reset would reseed their
  sample data.
- Teams, services, on-call windows, schedule rules and automation rules are matched by name and
  updated, so applying twice never duplicates them (reset does not remove them).
- Personas are bound to the tenant's accounts in e-mail order unless `--persona` says otherwise;
  the command prints each persona's login. `--grant-roles` adds the agent or admin role to the account's
  existing authorization (sandbox accounts already hold `user`) and keeps the roles it has; running it
  twice is harmless. If a grant does not happen, the command lists which, prints the likely cause (no provisioning key:
  run `pnpm demo:instance-standup` and recreate the services) and **exits non-zero**. Set the role in the Zitadel console
  if that does not help.
- **Records are dated into the past** (created, due and updated dates) so dashboards read as overdue
  and the analytics trend has history. A seeded record's history tab still shows seed time.

### Direct database access

```bash
docker compose exec ow-database psql -U platform -d platform

# Useful queries:
# All tenants
SELECT id, slug, status FROM tenants;

# Entity types for the dev tenant
SELECT name, slug FROM entity_types
WHERE tenant_id = '00000000-0000-0000-0000-000000000001';

# Applied migrations
SELECT * FROM drizzle.__drizzle_migrations ORDER BY created_at;
```

Zitadel's own database lives in the separate `zitadel-db` container (in
`../zitadel/`), not in `ow-database`:

```bash
(cd ../zitadel && docker compose exec zitadel-db psql -U zitadel -d zitadel)
```

---

## Backup & Disaster Recovery

**Policy (decided, [#192](../../issues/192)):**

- **RPO: 24 hours.** A nightly backup is sufficient at current scale — not an
  intra-day/PITR requirement. Revisit if a pilot contract ever requires tighter.
- **RTO: measured, not pre-committed.** The number below is the current
  baseline from the last supervised test restore, not a guaranteed SLA — see
  the caveat under "Verified" below before treating it as a production number.
- **Out of scope, deliberately** (not silently missing): point-in-time
  recovery / continuous WAL archiving (`wal-g`/`barman`), and per-tenant
  selective restore (this platform's shared-DB-with-RLS model, chosen in
  [ADR-001](decisions/ADR-001-multitenancy.md) partly _for_ backup
  simplicity, means a restore is whole-database, not single-tenant).

### What gets backed up

| Service                                             | Backed up?    | Why                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Postgres (`postgres` service)                       | Yes           | Primary store — tenant data, entities, workflows, automations. Critical.                                                                                                                                                                                                                                 |
| Local-disk file storage (`FILES_STORAGE_PATH_HOST`) | Yes           | Uploaded file attachments (`packages/files`; MinIO was decommissioned in PR #340). Critical, and not reconstructable from Postgres.                                                                                                                                                                      |
| Zitadel's database (`zitadel-db` container)         | Yes           | Accounts, organisations and roles. Its master key is not in the backup, and a restore needs the same one.                                                                                                                                                                                                |
| OpenBao                                             | Only if given | Its snapshots are made by whoever runs it. With `OPENBAO_SNAPSHOT_FILE` set, the latest one joins the set; without it, stored credentials cannot be restored.                                                                                                                                            |
| Redis                                               | No            | Queues (BullMQ), rate-limit counters, caches — all rebuildable/ephemeral.                                                                                                                                                                                                                                |
| Novu's Mongo                                        | No            | Notification delivery state — rebuildable; in-flight notifications may be lost on restore, which is an acceptable tradeoff for a non-critical store.                                                                                                                                                     |
| Superset metadata database (`superset`)             | No            | Deliberate (spec D5, #728): provisioned dashboards, charts and datasets are rebuilt from `docker/superset/tiles.yaml`; saved queries and charts users authored themselves are not, and are lost on a restore. No backup holds an erased person's Superset data, so nothing is re-erased after a restore. |

### Running a backup

```bash
# Ad hoc, from repo root, with the stack up (docker compose up -d):
./scripts/backup.sh

# Output: ./backups/<UTC timestamp>/postgres-platform.dump
#         ./backups/<UTC timestamp>/files/...
#         ./backups/<UTC timestamp>/zitadel.dump
#         ./backups/<UTC timestamp>/openbao.snap   (with OPENBAO_SNAPSHOT_FILE)
#         ./backups/<UTC timestamp>/manifest.txt   (OpenWind version, and what belongs together)

# Cron-able — override the output directory, everything else has dev defaults:
BACKUP_DIR=/var/backups/openwind ./scripts/backup.sh
```

The script uses `pg_dump --format=custom` (compressed, restorable with
`pg_restore`) and a plain recursive copy of the host's
`FILES_STORAGE_PATH_HOST` directory (default `../openwind-files`, same
variable `docker-compose.yml` bind-mounts into `ow-backend`/`ow-worker`). Like
Compose, it takes that variable from the shell first and then from `.env`, so
the cron and systemd examples below need not set it. See the script's own
header comment for the full list of overridable env vars.

**Version-bump policy applies here too**: this script assumes the `pg_dump`
client version bundled in this repo's pinned `postgres` image (see the
image-pinning policy above) — a version bump to that image is a deliberate,
separate change, never silently bundled with an unrelated diff.

A directory that ends in `.partial` is a backup that failed, not a backup.

**If someone else runs your Zitadel**, set `ZITADEL_BACKUP=external`. Otherwise the script fails when it finds no
`zitadel-db` container, so that a backup without accounts is never taken for a complete one.

### Encrypted copy at a second location

A backup on the same server is lost with the server. `scripts/backup-offsite.sh` takes a backup, encrypts it and copies it
elsewhere with [restic](https://restic.net), which runs in a container.

1. Create a bucket at **another provider or in another region** than the server, with credentials that can only use that
   bucket. SFTP and a mounted disk work too.
2. Write the settings to a file that only the backup user can read (`chmod 600`), one `KEY=value` per line, without quotes:

   ```bash
   RESTIC_REPOSITORY=s3:https://<endpoint>/<bucket>
   RESTIC_PASSWORD=<long random value, for example from: openssl rand -base64 32>
   AWS_ACCESS_KEY_ID=<key>
   AWS_SECRET_ACCESS_KEY=<secret>
   ```

3. **Keep `RESTIC_PASSWORD`, Zitadel's `ZITADEL_MASTERKEY` and OpenBao's unseal keys somewhere other than this server and
   the bucket**, such as a password manager that two people can open. Without them the copies cannot be read or used, and
   nobody can recover them for you.
4. Create the repository once, then run it:

   ```bash
   export OFFSITE_ENV_FILE=/etc/openwind/offsite.env
   ./scripts/backup-offsite.sh init
   ./scripts/backup-offsite.sh
   ./scripts/backup-offsite.sh list
   ```

It keeps 7 daily and 4 weekly copies (`KEEP_DAILY`, `KEEP_WEEKLY`), and deletes local sets older than 3 days
(`KEEP_LOCAL_DAYS`) once the new one is safely copied. **Erased or purged personal data stays in these copies until they
expire**, about four weeks with the defaults, so check that against what you promised your customers.

To fetch a copy, into a new directory:

```bash
./scripts/backup-offsite.sh restore latest /var/restore
```

Then follow [Restore the backup](runbooks/upgrade-and-rollback.md#restore-the-backup). Anyone who controls the server can
also delete the copies. If your storage provider offers versioning or object lock, turn it on.

### Scheduling (24h RPO)

Not yet wired to a production host — install one of the following on
whatever host runs the `docker compose` stack:

**cron** (simplest — add via `crontab -e` as the deploy user):

```cron
# Nightly at 02:00 server time — meets 24h RPO
0 2 * * * cd /path/to/OpenWind && OFFSITE_ENV_FILE=/etc/openwind/offsite.env BACKUP_DIR=/var/backups/openwind ./scripts/backup-offsite.sh >> /var/log/openwind-backup.log 2>&1
```

The log file above has no rotation configured and will grow unbounded — add a
`logrotate` entry for `/var/log/openwind-backup.log` if using cron, or prefer
the systemd timer below (logs to `journalctl`, rotated automatically).

**systemd timer** (preferred on a systemd host — survives reboots without
re-adding a crontab entry, and logs go to `journalctl` instead of a
hand-rolled log file):

```ini
# /etc/systemd/system/openwind-backup.service
[Unit]
Description=OpenWind nightly backup

[Service]
Type=oneshot
# Whoever runs `docker compose up -d` on this host — running as root
# unnecessarily widens blast radius if this script ever has a bug.
User=<deploy-user>
Group=<deploy-group>
WorkingDirectory=/path/to/OpenWind
Environment=BACKUP_DIR=/var/backups/openwind
Environment=OFFSITE_ENV_FILE=/etc/openwind/offsite.env
ExecStart=/path/to/OpenWind/scripts/backup-offsite.sh
```

```ini
# /etc/systemd/system/openwind-backup.timer
[Unit]
Description=Run openwind-backup.service nightly (24h RPO)

[Timer]
OnCalendar=*-*-* 02:00:00
Persistent=true

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl enable --now openwind-backup.timer
systemctl list-timers openwind-backup.timer   # confirm next run is scheduled
```

Either mechanism satisfies the 24h RPO — pick whichever fits the deploy
host's existing conventions. Neither is installed by this repo automatically;
a maintainer installs one on the actual production host.

**Make a failure reach someone.** Both scripts exit with an error when any part fails, but cron and systemd only log it.
Set `MAILTO` in the crontab or `OnFailure=` in the unit, and look at `backup-offsite.sh list` from time to time.

### Restoring

To restore a server, follow [Restore the backup](runbooks/upgrade-and-rollback.md#restore-the-backup). The commands below
only check that a backup is readable, and restore the uploaded files.

**Postgres** — check a backup in a scratch database. The two flags drop all permissions, so **the application cannot run on
this copy**:

```bash
docker compose exec postgres psql -U platform -d platform -c "CREATE DATABASE platform_restore_check;"
docker compose exec -T postgres pg_restore -U platform -d platform_restore_check \
  --no-owner --no-privileges < ./backups/<timestamp>/postgres-platform.dump
```

**Files** — stop the application first, then copy back to the storage path.
Unlike the Postgres restore above (which goes into a scratch database and is
safe to run live), this writes directly to the path `ow-backend`/`ow-worker`
actively read and write — restoring over a live directory can overwrite newer
legitimate uploads with older versions, or leave a dangling reference if a
file mid-ClamAV-scan gets clobbered:

```bash
# Stop the application before restoring files to avoid write conflicts
docker compose stop ow-backend ow-worker

# Prints the directory the containers use (from the shell, else .env, else the default). Check it before copying.
FILES_PATH="$(bash scripts/files-storage-path.sh)" && echo "$FILES_PATH"
cp -a ./backups/<timestamp>/files/. "${FILES_PATH:?no storage path}/"

# Restart after restore is verified
docker compose start ow-backend ow-worker
```

**Consistency note**: `pg_dump` takes a transactionally consistent snapshot;
the files copy does not — it's a point-in-time filesystem copy taken
separately, while the application may be mid-write. A file in
`packages/files`' atomic write pipeline (ClamAV-scanning a temp path, not yet
renamed to its final location) at backup time may be absent from the files
backup even though its Postgres row already exists, or vice versa. This is
acceptable at the current 24h RPO — the number of in-flight uploads at any
given moment is small — but is a real gap, not a hidden one.

**Verified 2026-08-25** (supervised test restore, dev stack,
`docker compose up -d postgres` only, no application traffic): a `pg_dump` of
a freshly-migrated (schema-only, no tenant data) `platform` database restored
into a scratch database via `pg_restore` in **~2 seconds**, with all tables
present; a files-directory backup/restore round-tripped a test file with
matching content. **Caveat: this RTO baseline was measured against an
empty/dev-scale database, not a production data volume** — restore time
scales with data size, so this number should be re-measured against a
realistic tenant data volume (or the actual production DB, during a
maintenance window) before being treated as a real SLA. Re-run and update
this timestamp+duration whenever that happens.

---

## Troubleshooting

### Login fails: mixed content error in browser console

```
Mixed Content: The page at 'https://...' requested an insecure resource 'http://...'
```

**Cause:** Zitadel was initialised with `ZITADEL_EXTERNALSECURE=false` (or not
set). The issuer URL in its database is `http://` but the page is served over
HTTPS — browsers block HTTP requests from HTTPS pages.

**Fix:** Wipe Zitadel and reinitialise with `ZITADEL_EXTERNALSECURE=true` set
_before_ running setup again. See the first-time setup warning in the
[OpenBao secrets runbook](runbooks/openbao-secrets.md#first-time-setup).

```bash
export ZITADEL_EXTERNALSECURE=true   # plus the rest of the deployment env vars
(cd ../zitadel && env -u COMPOSE_PROJECT_NAME docker compose down -v)
rm .env.local
./setup.sh
```

### `docker compose restart` does not pick up new env values

`docker compose restart` and `docker restart` reuse the existing container —
they do NOT re-read `env_file` or `environment` changes. Always use:

```bash
docker compose up -d --force-recreate ow-backend ow-frontend
```

### Logged in fine, but every page is blank / `/api/*` requests return the HTML shell

Login (Zitadel) working while the app itself shows nothing, with API calls in
the browser's Network tab returning `200`/`304` and an HTML document instead of
JSON, means Vite's dev server is falling back to `index.html` for `/api/*` —
its proxy for `/api` isn't configured. `apps/admin-ui` always calls the
relative path `/api/...`, which only works if the `ow-frontend` container has
`VITE_API_PROXY_TARGET` set (see `docker-compose.yml`). Force-recreate it to
pick up the fix:

```bash
docker compose up -d --force-recreate ow-frontend
```

### All API requests return 401 after login

The API container has a stale `ZITADEL_AUDIENCE` (project ID) from before
setup wrote the real one. Force-recreate it:

```bash
docker compose up -d --force-recreate ow-backend
```

### Setup fails at "Starting Zitadel and generating bootstrap PAT"

Zitadel takes up to 90s on first boot (runs its own database initialisation).
Check logs from inside the Zitadel compose project:

```bash
cd ../zitadel && env -u COMPOSE_PROJECT_NAME docker compose logs zitadel --tail=50
```

Common causes: a stale Zitadel database volume left over from a previous run
with _different_ generated credentials, or Postgres inside that project not yet
healthy. Setup (`setup.sh`, and `setup.bat` on Windows) stops when it finds such a
volume and `.env.local` has no key for it, and never deletes it, because it holds
every Zitadel user. Restore `.env.local` to keep those users, or remove Zitadel's
containers and volume as in [Resetting everything](#resetting-everything), then
re-run setup. The volume is called `<project>_zitadel_db_data`, where `<project>` is the `name:` on the
first line of `../zitadel/docker-compose.yml`; other checkouts have their own.

### Setup fails at "Running OpenWind bootstrap"

The script prints the failing step's output above the error. Common cause:
`.env.local` from a previous run has stale `ZITADEL_*` credentials that no
longer match the (re-created) Zitadel instance — see
[Resetting everything](#resetting-everything).

### Migration fails: `permission denied for database platform`

`DATABASE_URL` uses `app_user`, which lacks DDL privileges. Migrations must use
`MIGRATION_DATABASE_URL`. Verify `.env.local`:

```
MIGRATION_DATABASE_URL=postgresql://migration_user:migration_user_dev_password@localhost:5432/platform
```

If missing, it is in `.env.example` — copy it manually or re-run setup.

### Sandbox provisioning fails with a username validation error

Sandbox provisioning creates Zitadel users with a bare short username (for example `olivia.smith`,
no `@domain` suffix). That only works while the Zitadel domain policy has
`userLoginMustBeDomain = false`, which is the default. `userLoginMustBeDomain` is an
instance-level setting (an organisation can override it), so a deployment that turns it on makes
provisioning fail with an opaque Zitadel validation error. In the Zitadel Console, open
Instance Settings → Login → Username and check that "Require the organisation domain in the
username" is off (and that the sandbox org has no override).

### API exits at startup: module catalog is empty

The API reads the `modules` catalog as `app_user` before it listens and exits non-zero if it has
no rows, because `app_user` cannot write it. `docker compose up -d` now runs the migration step for
you through the one-shot `ow-migrate` service, and the backend and worker wait for it, so this only
happens when that service failed (check `docker compose logs migrate`) or in host mode. To run the
step yourself as `migration_user`, which also syncs the catalog, then start the API again:

```bash
pnpm db:migrate        # host mode; needs MIGRATION_DATABASE_URL in .env.local
# or, in the compose stack:
docker compose run --rm migrate
```

`pnpm reset:data` clears and re-syncs the catalog in one transaction, so it never leaves it empty.

### Port already in use

```bash
# macOS/Linux
lsof -i :3001
# Windows PowerShell
netstat -ano | findstr :3001
```

Change the conflicting host port: `ADMIN_UI_HOST_PORT` / `ZITADEL_HOST_PORT` env vars for the
frontend/Zitadel ports (see the production section), `POSTGRES_HOST_PORT` / `PGBOUNCER_HOST_PORT` / `REDIS_HOST_PORT` / `OPENBAO_HOST_PORT`
for direct host-mode access, or edit `docker-compose.yml` directly for the others.

### Platform-specific notes

**macOS (Apple Silicon):** All images use multi-arch variants. If you see
`exec format error`, ensure Docker Desktop uses the Apple Silicon VM (not Rosetta).

**Linux:** Ensure your user is in the `docker` group:

```bash
sudo usermod -aG docker $USER && newgrp docker
```

**Windows:** Run `setup.bat` from PowerShell, CMD, or by double-clicking it —
it delegates to `scripts/setup.ps1` internally. Docker Desktop must be
running. No WSL2 or Git Bash required for setup itself (Git Bash is only
needed if you want to run `setup.sh` instead).
