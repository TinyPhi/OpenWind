# Prepare a demo machine

**For:** a technical person setting up a laptop that someone else (or you) will present from.
**Time:** about 45 minutes the first time, most of it image downloads and builds.
**You end with:** OpenWind running locally, a sandbox organisation loaded with a demo pack, the sign-ins for each
persona, and a filled-in [presenter card](presenter-card-template.md).

Nothing here touches a real server. The stand-up script refuses to run unless every identity-provider setting the
stack uses points at this machine.

## 0. What you need

| Need              | Detail                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Machine           | macOS or Linux, about 8 GB free memory (the running stack measured about 1.1 GB; builds use more)                                                |
| Docker            | OrbStack or Docker Desktop on macOS, Docker Engine on Linux, with Compose able to run `docker compose config --format json` (tested with v5.5.0) |
| Node and pnpm     | Node 22 or newer, pnpm 11.13 or newer (`corepack enable` gives you the right pnpm)                                                               |
| git               | Access to this repository and, if you have it, the private packs repository                                                                      |
| Free ports        | 3001, 3002, 5432, 6379, 6432, 8080, 8200                                                                                                         |
| Another OpenWind? | Only one stack per machine: container names such as `ow-database` are fixed. See "Troubleshooting".                                              |

Windows: use WSL2.

## 1. Clone and start the base stack

`setup.sh` creates a sibling folder `../zitadel` for the sign-in service, so clone into a folder whose parent you are
happy to have a new `zitadel` directory in.

```bash
git clone https://github.com/TinyPhi/OpenWind.git
cd OpenWind
./setup.sh
```

`setup.sh` starts Postgres, Redis, the secrets store, Zitadel, the API and the UI, creates `.env.local`, and prints:

- the app address (usually `http://localhost:3001`) and the Zitadel address,
- the Zitadel console admin login and two ordinary app logins (`owAdmin`, `owUser`),
- the **compose project name** (`openwind-` and a hash of the folder path).

Write the project name down; you need it in step 3.

Several accounts appear from here on (the identity-provider admin, the operator, a provisioning service account, the sandbox
logins). [Accounts and sign-ins](accounts-and-sign-ins.md) says which is which and how to recover each.

## 2. Install the tooling

The demo commands run on the host, so install the workspace and build what the worker needs:

```bash
pnpm install --frozen-lockfile
pnpm turbo run build --filter=@platform/worker^...
```

## 3. Create the platform-admin operator and the provisioning key

A sandbox is created by a _platform admin_, a role `setup.sh` does not create. One command does it all, idempotently:

```bash
pnpm demo:instance-standup
```

It prints the **operator's password once**. Copy it now; a re-run will not show it again. It also adds two lines to
`.env.local` (the provisioning key and a setting that replaces the e-mailed login code on a laptop) and changes nothing
else in that file. It refuses to run if anything in the stack points at a real server.

Then tell your shell the project name from step 1 and **recreate** the two services **by name**, so they read the new
lines:

```bash
export COMPOSE_PROJECT_NAME=<the name setup.sh printed in step 1>
docker compose up -d --force-recreate ow-backend ow-worker
```

Never run a bare `docker compose up -d`: `.env.local` enables the reporting profile and that starts Superset, which is
not needed and is heavy.

## 4. Create the sandbox

1. Open `<app address>/platform-admin/login` and sign in as the operator (`demo.operator` unless you changed it).
2. **New sandbox.** Name it as the audience should see it (the engine does not depend on the name; the pack's README may suggest one).
3. **Untick "Include the standard business modules".** The pack brings its own configuration; leaving it ticked adds
   seven modules and 34 sample records that clutter the dashboard.
4. Set the trial length longer than the demos you plan (180 days is fine).
5. **Create sandbox.** Wait until it says _Sandbox ready_.
6. **Copy the credentials now** (or _Download CSV_). They are shown once and cannot be shown again. They hold one
   login per seeded account.

Store the CSV somewhere private, not in the repository.

## 5. Put the pack in place and load it

If you have access to the private packs repository:

```bash
git clone <packs-repository-url> demo-packs
```

`demo-packs/` is git-ignored, so it cannot be committed by accident.

Find the sandbox's tenant id in the platform-admin list (or ask the database: `docker compose exec ow-database psql
-U platform -d platform -c "select id, name from tenants order by created_at desc limit 5"`).

```bash
pnpm demo:validate <pack-id>                                              # no database; checks the pack itself
pnpm demo:apply   <pack-id> --tenant <tenant-id> --wipe --grant-roles     # loads it
pnpm demo:verify  <pack-id> --tenant <tenant-id>                          # replays the demo path, rolled back
```

- `--wipe` clears records the pack owns first, so the command can be run again and again.
- `--grant-roles` gives the pack's agent and admin personas their roles in the identity provider. If a role cannot be
  granted the command lists which, says the likely cause (usually the step 3 recreate was missed) and **exits with an
  error**. Fix it and run the command again, or set the role in the Zitadel console (see "Troubleshooting"), then run
  `demo:verify`.
- `demo:apply` ends by printing each persona's login. Compare them with the CSV from step 4.

`demo:verify` must say every step passed. If it does not, do not hand the laptop over.

## 6. Check it as a user would

Do this in a **fresh browser profile** (or private window) for each persona, because browsers keep one signed-in user
per site:

1. Open the app address, sign in as each persona, and walk their part of the pack's demo script.
2. If the demo includes a phone, open the app from it on the same Wi-Fi. A phone cannot reach `localhost`, so the app
   and sign-in addresses must be the laptop's LAN address. Run `demo:instance-standup` with the local values
   _first_, and only then change the addresses (see the note after the script's description in
   [local-setup](../local-setup.md#a-demo-instance-on-a-laptop)). Test this early; it is the step most likely to
   need a second attempt.
3. Close the lid, open it, and check it still works. Laptops that sleep drop their network connections.

## 7. Prepare the presenter card

Copy [presenter-card-template.md](presenter-card-template.md), fill it in, print it. It is the only document a
non-technical presenter has to hold. Keep the filled copy **outside** the repository (it holds passwords).

Hand over: the laptop, the printed card, and a link to [Present a demo](presenting-a-demo.md).

## Troubleshooting

| What you see                                                  | Why and what to do                                                                                                                                                                |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup.sh` fails with a container name already in use         | Another OpenWind stack exists. Stop it, then `docker rename ow-database ow-database-old` (same for `ow-cache`, `ow-pgbouncer`, `ow-redis-cache`, `ow-secrets`). The data is kept. |
| `demo:instance-standup` says it refuses                       | It will not run unless every identity-provider setting is local. The message names the setting; fix it, do not bypass it.                                                         |
| It says it cannot read the Compose configuration              | Your Compose is too old for `docker compose config --format json`. Update Docker.                                                                                                 |
| Creating a sandbox fails with `SANDBOX_ORG_CREATE_FAILED`     | The worker has no provisioning key. Re-run `pnpm demo:instance-standup`, then recreate `ow-worker` (`docker compose up -d --force-recreate ow-worker`).                           |
| The platform-admin login asks for an e-mailed code            | The stand-up's MFA bypass is not active on the API. Re-run the stand-up, then `docker compose up -d --force-recreate ow-backend`.                                                 |
| The dashboard is empty after signing in with a script         | The token needs the `urn:zitadel:iam:user:resourceowner` scope.                                                                                                                   |
| `demo:apply` refuses: tenant already has records of the pack  | Add `--wipe`.                                                                                                                                                                     |
| `demo:apply --wipe` refuses: core modules are installed       | The sandbox was created with the box ticked. Create a new sandbox, or uninstall the seven modules as its admin first.                                                             |
| `--grant-roles` reports a failure, or the persona has no role | Zitadel console, Users, the persona, Authorizations, add the role (`agent` or `admin`) on the OpenWind project.                                                                   |
| `demo:verify` fails on one step                               | Run `demo:apply --wipe` again, then verify. If it fails twice, stop and tell the pack's owner which step.                                                                         |
| Port already in use                                           | Something else holds 3001, 5432, 6379, 8080 or 8200. Stop it.                                                                                                                     |
| Tests fail while the worker is up                             | Not demo-related. A running `ow-worker` shares Redis with the test suite; stop it while running tests.                                                                            |

## Updating and tearing down

- **Update the code:** `git pull`, `pnpm install --frozen-lockfile`, rebuild as in step 2, `docker compose up -d
--build ow-backend ow-worker ow-frontend`. Then re-run `demo:apply --wipe` and `demo:verify`.
- **Stop for the night:** `docker compose stop`. Everything, including the sandbox, is still there on `start`.
- **Remove everything:** `docker compose down -v` (deletes the data), then delete the checkout and `../zitadel`.
