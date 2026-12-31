# Choose your services

OpenWind needs a login service and a database, and can use an e-mail service and a secrets manager. You can run them
yourself or use managed ones. This page lists the choices and shows how to run OpenWind in production with an outside
Zitadel and no OpenBao.

## The choices

| Service         | Choice                     | Settings                                                              | More                                                               |
| --------------- | -------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Login           | Zitadel on the same server | `ZITADEL_DEPLOYMENT=local` (default)                                  | [Identity options](identity-options.md)                            |
|                 | Zitadel Cloud, or your own | `ZITADEL_DEPLOYMENT=external`, `ZITADEL_URL`                          | [Use a Zitadel you already run](identity-options.md)               |
| E-mail          | None: in-app only          | Nothing to set                                                        | [E-mail options](email-options.md)                                 |
|                 | Your own delivery service  | `NOTIFICATION_PROVIDER=service` (default), `NOTIFICATION_SERVICE_URL` | [Outbound contract](notification-outbound-contract.md)             |
|                 | Novu, Cloud or your own    | `NOTIFICATION_PROVIDER=novu`, `NOVU_API_URL`, `NOVU_API_KEY`          | [Use Novu](email-options.md#use-novu)                              |
| Secrets         | OpenBao                    | `SECRETS_PROVIDER=openbao` (default), `OPENBAO_*`                     | [OpenBao runbook](runbooks/openbao-secrets.md)                     |
|                 | Doppler, or any other      | `SECRETS_PROVIDER=none`                                               | [Below](#use-doppler-or-another-secrets-manager)                   |
| Database, Redis | In the compose file        | Passwords only                                                        | An outside database or Redis is not covered by these compose files |

Two production setups come with a compose file:

|                    | `docker-compose.prod.yml`                                                              | `docker-compose.managed.yml`      |
| ------------------ | -------------------------------------------------------------------------------------- | --------------------------------- |
| Login              | Zitadel on the same server, or an outside one with an empty `openwind_zitadel` network | An outside Zitadel (`https`) only |
| Secrets            | OpenBao                                                                                | From the environment or Doppler   |
| E-mail             | Any choice above                                                                       | Any choice above                  |
| Reports (Superset) | Yes                                                                                    | No                                |

**What you give up without OpenBao.** OpenWind never stores a credential unencrypted, so connector credentials cannot
be saved and WhatsApp alerts cannot be used. If your database already holds such a credential, OpenWind does not start
in this setup: remove them first. [Choosing where secrets live](secrets-options.md) has the details and the steps.

The rest of this page is about `docker-compose.managed.yml`.

## Where the settings come from

Copy `.env.managed.example` to `.env.managed.local` and fill it in. Git and the image builds ignore that name.

Compose reads the file first, and a value that is already in the environment wins. Always pass `--env-file`: without it
Compose reads the repository's `.env`, which holds development values.

If a required setting is missing, Compose stops and names it. The values that setup creates are checked when the
containers start: see `docker compose logs`.

The API and the worker get only the settings listed in the file. To pass another one from `.env.example`, put it under
`environment:` in a small compose file of your own and add that file as the last `-f`.

A secret in the environment can be read by anyone who can use Docker on the server (`docker inspect`). Limit who can.

### Use Doppler or another secrets manager

OpenWind needs no plugin for this. The manager starts Compose with your secrets in the environment, and Compose gives
each container only the ones it needs. With Doppler:

1. Keep the addresses and folders in `.env.managed.local`, and leave the secrets out of it. Put the secrets in a Doppler
   config, under the same names.
2. On the server, install the Doppler CLI and give it a token that can only read that config.
3. In the steps below, start every Compose command through Doppler. That is one change, in the short name:

   ```bash
   DC="doppler run -- docker compose --env-file .env.managed.local -f docker-compose.yml -f docker-compose.managed.yml"
   ```

Keep `--env-file` here too. Without it, a secret that is missing in Doppler is silently taken from the repository's
`.env`; with it, Compose stops and names the secret.

After you change a secret in Doppler, run `$DC up -d`: a running container keeps the old value. A database password needs
[one more step](#change-a-database-password). Containers that restart by themselves, for example after a reboot, keep
their values and do not need Doppler.

Another manager works the same way if it has a "run a command with these secrets" tool.

## First run

Use a server that runs no other OpenWind. This setup has its own project (`openwind-managed`) and its own data volumes,
so the development compose file cannot attach your database. The container names are the same, so Docker refuses to
start both. You need Docker with Compose 2.24.4 or newer.

1. **Prepare Zitadel.** Create a service user that is an owner of the organisation, and a personal access token for it
   with a short expiry. [Identity options](identity-options.md) says why and what setup changes.

2. **Prepare the server.** The app runs as user 1000 and must own the files folder.

   ```bash
   sudo mkdir -p /srv/openwind/files /srv/openwind/bootstrap-out /srv/openwind/backups
   sudo chown 1000:1000 /srv/openwind/files
   sudo chmod 750 /srv/openwind/files
   sudo chmod 700 /srv/openwind/bootstrap-out /srv/openwind/backups
   cp .env.managed.example .env.managed.local && chmod 600 .env.managed.local
   ```

   Fill in the addresses and the five secrets. The three database passwords must have only letters and digits: they become
   part of connection addresses, and Postgres does not start with any other character in them. Then set a short name for the long command, and check the settings:

   ```bash
   DC="docker compose --env-file .env.managed.local -f docker-compose.yml -f docker-compose.managed.yml"
   $DC config --quiet
   ```

3. **Run setup once.** It creates the database with your passwords, applies the migrations and configures Zitadel. It
   creates no demo users (`BOOTSTRAP_DEMO_USERS=false` is fixed in this file).

   ```bash
   read -rs ZITADEL_SETUP_PAT && export ZITADEL_SETUP_PAT   # paste the token; it is not shown
   $DC --profile bootstrap run --rm --build bootstrap
   unset ZITADEL_SETUP_PAT
   ```

4. **Keep what setup created.** It is in `/srv/openwind/bootstrap-out/new-secrets.env`, as JSON. Copy these five values
   to `.env.managed.local` or your secrets manager, delete the file (`sudo shred -u`), then delete the token in Zitadel:
   `ZITADEL_AUDIENCE`, `ZITADEL_INTROSPECTION_CLIENT_ID`, `ZITADEL_INTROSPECTION_CLIENT_SECRET`,
   `ZITADEL_OIDC_CLIENT_ID` and `ZITADEL_KEY_JSON`. Ignore the others.

   `ZITADEL_KEY_JSON` belongs to the service user from step 1, so it has the same rights as the token, lasts for years
   and is given to the API and the worker. Protect it like a password and
   [rotate it](deployment-hardening.md#zitadel-machine-key-rotation).

5. **Link the tenant to your Zitadel organisation.** In production, nobody can sign in until this is done. Setup created
   one tenant, "Demo Company". Copy the organisation's id from the Zitadel console and give the tenant your name:

   ```bash
   $DC --profile bootstrap run --rm --no-deps -w /app/packages/db bootstrap \
     pnpm exec tsx src/run-link-tenant.ts --org <organisation id> --name "<your organisation>" \
     --operator <your e-mail or handle>
   ```

   Check the id twice: everyone with a role on the OpenWind project who signs in from that organisation gets into this
   tenant. The command cannot tell a wrong id from a right one, but it refuses an organisation that another tenant has.
   It changes an existing link only with `--tenant <tenant id> --replace`. Every change is recorded in the audit log with
   the old and new organisation and the operator. After a change, the API can keep the old answer for five minutes.

   If you run several tenants, link the platform operators' tenant (`PLATFORM_ORG_ID`) first. Then no other tenant can be
   linked to their organisation.

6. **With Novu, create the e-mail template.**

   ```bash
   $DC --profile bootstrap run --rm --no-deps bootstrap tsx scripts/setup-novu.ts
   ```

7. **Start OpenWind.** The first start is slow: ClamAV downloads its virus database, and the worker waits for it.

   ```bash
   $DC up -d --build
   $DC ps
   curl -fsS http://127.0.0.1:3002/ready
   $DC exec ow-backend printenv NODE_ENV    # production
   $DC exec ow-worker printenv NODE_ENV     # production
   ```

8. **Set up the reverse proxy** (next section), grant the `admin` role on the OpenWind project to a person in Zitadel,
   and sign in. People who should be given work need the `user` role too. Add the modules you need on the Templates page. Then create and assign a ticket, receive the e-mail and open its link.

## Reverse proxy and https

Every port is open on `127.0.0.1` only, so a reverse proxy with a certificate on the same server is required. The
frontend here is a plain file server: unlike the development one, it does not pass API calls on. The proxy must send
each path to the right place:

| Path       | Send to                 | Note                                   |
| ---------- | ----------------------- | -------------------------------------- |
| `/api/v1/` | `http://127.0.0.1:3002` | Keep the path                          |
| `/api/`    | `http://127.0.0.1:3002` | Remove `/api` from the front           |
| `/ws/`     | `http://127.0.0.1:3002` | WebSocket; do not log the query string |
| the rest   | `http://127.0.0.1:3001` |                                        |

For nginx, inside the `https` server block:

```nginx
client_max_body_size 105m;
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto https;

# The longest matching path wins. The slash after the port in /api/ is what removes "/api".
location /api/v1/ { proxy_pass http://127.0.0.1:3002; }
location /api/    { proxy_pass http://127.0.0.1:3002/; }
location /        { proxy_pass http://127.0.0.1:3001; }
location = /api/metrics { return 404; }   # read metrics on the server itself, not over the internet
location /ws/ {
    access_log off;                  # the address carries a sign-in token,
    error_log /dev/null crit;        # which nginx also writes to its error log
    proxy_pass http://127.0.0.1:3002;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
}
```

With a proxy like this one, which sets the forwarding headers itself, set `TRUST_PROXY=true`. Without it, all visitors
share one rate limit. Redirects, TLS versions and the rest of the checklist are in
[Deployment hardening](deployment-hardening.md).

## Keep Redis private

Redis has no password here, as in `docker-compose.prod.yml`. Only the containers and programs on the server itself can
reach it, on `127.0.0.1`. Never publish its port on another address, in a compose file of your own or through a
firewall rule, tunnel or proxy: anyone who reaches it can read and change jobs and sessions.

## Update

```bash
sudo env COMPOSE_PROJECT_NAME=openwind-managed FILES_STORAGE_PATH_HOST=/srv/openwind/files \
  BACKUP_DIR=/srv/openwind/backups ./scripts/backup.sh
git pull
$DC --profile bootstrap run --rm --build -w /app/packages/db bootstrap pnpm exec tsx src/run-migrations.ts
$DC up -d --build
```

The migration command does not touch Zitadel. Run the whole setup again (step 3, without the token) only when the
changelog says so. It signs in with `ZITADEL_KEY_JSON`.

## Backup

Back up every night, encrypted, to another machine: the database and the files
([Backup & Disaster Recovery](local-setup.md#backup--disaster-recovery)), and your settings. Zitadel and Novu hold their
own data, so check what your plan there backs up. For the backup script and for the restore commands on that page, set
`COMPOSE_PROJECT_NAME=openwind-managed`, or they look for the development database. Try a restore before you need one.

## Change a database password

The script that sets your passwords runs **only once, when the database is created**. Later, a changed
`POSTGRES_PASSWORD`, `APP_USER_PASSWORD` or `MIGRATION_USER_PASSWORD` does nothing in the database until you run the
script again. Change the setting, then:

```bash
$DC up -d postgres
$DC exec -T postgres psql -v ON_ERROR_STOP=1 -U platform -d platform -f /docker-entrypoint-initdb.d/002_role_passwords.sql
$DC up -d
```

Between the two steps Postgres is reported as unhealthy, because its health check signs in with the new password.

Do the same if the database was created by another compose file, or if its very first start was interrupted. Until then
it has the development passwords, and OpenWind does not start on it.

## Not verified yet

The compose file is checked by tests, but nobody has run this setup from start to finish on official code. Try it on a
test server first.
