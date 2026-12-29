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
|                 | From the environment       | `SECRETS_PROVIDER=none`                                               | Below                                                              |
| Database, Redis | In the compose file        | Passwords only                                                        | An outside database or Redis is not covered by these compose files |

Two production setups come with a compose file:

|                    | `docker-compose.prod.yml`                                                              | `docker-compose.managed.yml`      |
| ------------------ | -------------------------------------------------------------------------------------- | --------------------------------- |
| Login              | Zitadel on the same server, or an outside one with an empty `openwind_zitadel` network | An outside Zitadel (`https`) only |
| Secrets            | OpenBao                                                                                | From the environment              |
| E-mail             | Any choice above                                                                       | Any choice above                  |
| Reports (Superset) | Yes                                                                                    | No                                |

**What you give up without OpenBao.** OpenWind never stores a credential unencrypted, so connector credentials cannot
be saved and WhatsApp alerts cannot be used. If your database already holds credentials that OpenBao encrypted, do not switch: they
cannot be read without it.

The rest of this page is about `docker-compose.managed.yml`.

## Where the settings come from

Copy `.env.managed.example` to `.env.managed.local` and fill it in. Git and the image builds ignore that name.

Compose reads the file first, and a value that is already in the environment wins. So a secrets manager needs no special
support: leave the secrets out of the file and start Compose through the manager's own "run a command with these secrets"
tool. Always pass `--env-file`, even then: without it Compose reads the repository's `.env`, which holds development
values.

If a required setting is missing, Compose stops and names it. The values that setup creates are checked when the
containers start: see `docker compose logs`.

The API and the worker get only the settings listed in the file. To pass another one from `.env.example`, put it under
`environment:` in a small compose file of your own and add that file as the last `-f`.

A secret in the environment can be read by anyone who can use Docker on the server (`docker inspect`). Limit who can.

## First run

Use a server that runs no other OpenWind: the container names, the project name and the database volume are the same as
in the development setup. You need Docker with Compose 2.24.4 or newer.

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

   Fill in the addresses and the five secrets. Then set a short name for the long command, and check the settings:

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

5. **Link the tenant to your Zitadel organisation.** In production, nobody can sign in until this is done. There is no
   command or screen for it yet, so it is one SQL statement. Setup created one tenant, "Demo Company". Copy the
   organisation's id from the Zitadel console and give the tenant your name:

   ```bash
   $DC exec -T postgres psql -v ON_ERROR_STOP=1 -U platform -d platform <<'SQL'
   UPDATE tenants SET zitadel_org_id = '<organisation id>', name = '<your organisation>'
   WHERE id = '00000000-0000-0000-0000-000000000001';
   SQL
   ```

   It must answer `UPDATE 1`. If you change the link later, the API can keep the old answer for five minutes.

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
   and sign in. Add the modules you need on the Templates page. Then create and assign a ticket, receive the e-mail and open its link.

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

## Update

```bash
sudo env FILES_STORAGE_PATH_HOST=/srv/openwind/files BACKUP_DIR=/srv/openwind/backups ./scripts/backup.sh
git pull
$DC --profile bootstrap run --rm --build -w /app/packages/db bootstrap pnpm exec tsx src/run-migrations.ts
$DC up -d --build
```

The migration command does not touch Zitadel. Run the whole setup again (step 3, without the token) only when the
changelog says so. It signs in with `ZITADEL_KEY_JSON`.

## Backup

Back up every night, encrypted, to another machine: the database and the files
([Backup & Disaster Recovery](local-setup.md#backup--disaster-recovery)), and your settings. Zitadel and Novu hold their
own data, so check what your plan there backs up. Try a restore before you need one.

## Change a database password

Setup uses your passwords only when it creates the database. To change one later, change the setting, then:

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
