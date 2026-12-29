# OpenWind Setup

Moved to [`docs/local-setup.md`](docs/local-setup.md) — see that file for local development and production (HTTPS) setup instructions.

## Use a Zitadel you already run

By default, setup starts its own Zitadel. To use one you already run, including Zitadel Cloud, set
`ZITADEL_DEPLOYMENT=external`. Setup then starts no Zitadel and configures yours. The address must be `https`.

First, in the Zitadel console, create a service user that is an owner of your organisation, and a personal access token
for it with a short expiry. Then:

```bash
export ZITADEL_DEPLOYMENT=external
export ZITADEL_URL=https://auth.example.com      # your Zitadel
export APP_URL=http://localhost:3001             # where people open OpenWind
read -rs ZITADEL_SETUP_PAT && export ZITADEL_SETUP_PAT   # paste the token; first run only
./setup.sh
unset ZITADEL_SETUP_PAT
```

On Windows, set the same names with `$env:NAME = "value"` in PowerShell and run `.\setup.bat`.

Afterwards:

1. Check that `.env.local` has `ZITADEL_KEY_JSON` and `ZITADEL_SERVICE_ACCOUNT_KEY`, then delete the token in the console.
   If you had put the token in `.env.local`, setup has removed it from there.
2. In the console, grant the `admin` role on the OpenWind project to yourself. Setup does not make anyone an admin.
3. Setup writes `ZITADEL_URL` to `.env`, so a later `docker compose up` keeps using your Zitadel. Git tracks that file:
   do not commit the change. Setup puts the old value back when you run it with `ZITADEL_DEPLOYMENT=local`. That run
   also replaces the saved key: to go external again later, you need a new token and `ZITADEL_AUDIENCE`. If you set
   `APP_URL`, export it again in a new terminal before you run `docker compose` by hand.

Setup creates no demo users in this mode. `BOOTSTRAP_DEMO_USERS=true` turns them on, but they share a password that is
in the public repository, so never use it on an instance other people can reach.

Setup remembers the choice in `.env.local`, so later runs need only `./setup.sh`. This setup script is for development and test machines; for production, follow the
[OpenBao production runbook](docs/runbooks/openbao-secrets.md).

What setup changes in your Zitadel, and what is not verified yet on Zitadel Cloud, is in
[Choosing how OpenWind signs people in](docs/identity-options.md).
