# Choosing how OpenWind signs people in

OpenWind does not store passwords or run a login page of its own. People sign in through an OpenID Connect
(OIDC) identity provider, and OpenWind trusts the tokens it issues. This page says what you can run today,
what is untested, and what is not built, so you can pick for a laptop demo, a presentation, or a real
deployment. Last reviewed 2026-12-28.

## What "identity provider" does for OpenWind

Two different jobs, which matter when you compare options:

- **Sign-in.** A person proves who they are and receives a token. OpenWind reads who they are, which
  organisation they belong to, and their roles. Any OIDC provider can do this in principle.
- **Provisioning.** OpenWind itself, with no person signing in, creates and removes things inside the
  provider: an organisation and seeded accounts for each demo sandbox, role grants, deletion of a user for a data-erasure
  request, and the org-chart metadata. This needs the provider's administration API and a service account.
  Without it, an operator does these by hand in the provider's console, and sandboxes cannot be created
  automatically.

## Options

| Option                                                                       | Status                                                           | Good for                                                             | What to know                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Self-hosted Zitadel** (what `setup.sh` starts)                             | **Supported and tested.** Pinned to v4.20.6                      | A laptop, a single demo or presentation server, a real deployment    | Full feature set: sign-in, sandbox provisioning, user deletion, org-chart metadata. About 1 GB of RAM for Zitadel and its database. Runs fully offline on a laptop.                                                                                                                 |
| **Zitadel Cloud** (your own instance)                                        | **Sign-in tested; setup and sandbox provisioning not verified.** | A demo or hosted box where you would rather not run Zitadel yourself | Set `ZITADEL_DEPLOYMENT=external`, see below. Needs internet at the demo.                                                                                                                                                                                                           |
| **Another OIDC provider** (Keycloak, Authentik and others)                   | **Not supported yet**                                            | Nothing today                                                        | OpenWind reads two Zitadel-specific claims (organisation and roles) and calls Zitadel's administration API for provisioning. A provider-neutral layer is planned, not built; the requirements are written down in `docs/specs/identity-provider-requirements.md` once it is merged. |
| **Built-in demo login** (sign in with an emailed code, no external provider) | **Not built**                                                    | Letting a prospect play with their own email address                 | A real feature: OpenWind would sign its own tokens and accept them only for sandbox tenants. Owner decision 2026-12-09: revisit it when prospects need playground access, not for presentations.                                                                                    |

### Using a Zitadel you already run, including Zitadel Cloud

Setup can configure a Zitadel that is already running instead of starting one. Two settings control it:

| Setting                | Values                        | What it does                                                                                                                                                                    |
| ---------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ZITADEL_DEPLOYMENT`   | `local` (default), `external` | `local`: setup starts Zitadel on this machine. `external`: setup starts no Zitadel and configures the one at `ZITADEL_URL`, which must be `https`. Any other value stops setup. |
| `BOOTSTRAP_DEMO_USERS` | `true`, `false`               | Whether setup creates the demo users. The default is `true` for `local`, and `false` for `external` and in production.                                                          |

If you set neither, setup works as before. The demo users share a password that is in the public repository, so never
turn them on for an instance that other people can reach.

**First run**

1. In the Zitadel console, create a service user and make it an owner of the organisation OpenWind will use.
2. Create a personal access token for that user, with a short expiry.
3. In the shell, set `ZITADEL_DEPLOYMENT=external`, `ZITADEL_URL` and `APP_URL`, and pass the token once as
   `ZITADEL_SETUP_PAT`. Then run setup. [SETUP.md](../SETUP.md#use-a-zitadel-you-already-run) has the commands.
4. Setup creates a key for the same service user and saves it as `ZITADEL_KEY_JSON` and
   `ZITADEL_SERVICE_ACCOUNT_KEY`. Check that both are saved, then delete the token in the console. Later runs use the key.
   If the token was in `.env.local`, setup removes it from there once the key is saved.
5. In the console, grant the `admin` role on the OpenWind project to the person who will run OpenWind.

**Use one Zitadel organisation per OpenWind.** If the organisation already has a project named OpenWind that this setup
did not create, setup stops before it changes anything. If the project does belong to this install, for example
because `.env.local` was lost, set `ZITADEL_AUDIENCE` to the project id shown in the message and run setup again.

**Who can sign in.** Setup turns on the role check of a project it creates, so Zitadel lets in only people who have a
role on the OpenWind project. Keep it on: if the project already exists and its role check is off, setup stops and
changes nothing. Turn on "Only authorized users can authenticate" on the project in the console, then run it again. In a development setup, OpenWind puts everyone who can sign in, from any organisation it
does not know, into the one development tenant (`DEV_TENANT_ID` in `.env.local`).

**What setup changes in your Zitadel.** It creates or updates the OpenWind project, its roles, the web application and
the introspection application. It does not change the organisation's sign-in policy, and it does not make anyone an
admin.

**What the service user can do matters.** The running app uses the same service user, so its rights decide what
OpenWind can do in Zitadel. Treat its key as a secret and rotate it (see
[Zitadel machine-key rotation](deployment-hardening.md#zitadel-machine-key-rotation)).

**Sandboxes need a second service account.** Creating a sandbox creates an organisation, which uses a separate key
(`ZITADEL_PROVISIONING_KEY_JSON`) for an account with the instance-level `IAM_ORG_MANAGER` role. Setup does not create
that account.

**Current limits.** The compose file still expects the Docker network `openwind_zitadel`, so setup creates an empty one.
The backend and the worker take the Zitadel address from the shell or `.env`, not from `.env.local`, so setup saves
`ZITADEL_URL` in `.env`. Git tracks that file: do not commit the change. For production without OpenBao,
`docker-compose.managed.yml` needs neither: see [Choose your services](choose-your-services.md).

### Zitadel Cloud, what to check before relying on it

Prices and limits change, so they are not copied here; read the vendor's pricing page before you plan. What to look for:
the daily-active-user limit of the free plan against the number of people who will sign in, the regions on offer, and
which plan lists a custom domain (you need one if the sign-in page should carry your own host name).

**Tested:** on a test deployment, sign-in, role checks and ticket work ran against Zitadel Cloud.

**Not verified yet.** Test these before you rely on them:

- setup with `ZITADEL_DEPLOYMENT=external` against a Cloud instance, from an empty organisation to a first sign-in;
- creating a sandbox end to end, and signing in with one of its seeded accounts;
- deleting a user, for a data-erasure request.

For a demo, also check that a laptop on the venue's network can reach the instance.

### What a deletion does and does not remove (any Zitadel)

Deleting a user or organisation stops the person signing in and being served, but Zitadel keeps its event history,
which includes the earlier name, email and phone number. This is true of Cloud as well. Keep sensitive values in
OpenWind rather than in the Zitadel profile.

## For demos and presentations

- **Laptop:** the self-hosted Zitadel from `setup.sh`. Nothing else is needed, and it works without a network.
- **A single cloud server made for the demo:** the same stack on a small virtual machine (about 4 vCPU and 8 GB of
  RAM), with Superset left off. **Turn ClamAV on** (`docker compose --profile av up -d`, `SKIP_AV_SCAN=false`, about
  1.5 GB more RAM, so about 10 GB in all) for any server prospects sign in to: with the scan
  skipped, a prospect's upload is stored unscanned and served to others in that sandbox from a host under OpenWind's name.
  Skip it only on a laptop or a presenter-only demo (see `docs/local-setup.md` and `docs/deployment-hardening.md`).
- **Prospects:** each gets a sandbox with seeded accounts, a login link and a password. No email is involved.
  The passwords are random and made for that sandbox, so one password is never shared between prospects. The platform
  admin who creates the sandbox reads them once on the handover screen (they are kept for 7 days, then gone) and gives
  them to the prospect directly. Nothing rotates them after the demo, and deleting a sandbox does not yet remove its
  accounts from Zitadel (#1265): when a demo is over, remove them there.

## Decisions, 2026-12-09

- Presentations run on the self-hosted Zitadel, from a laptop or a purpose-made demo server.
- Zitadel Cloud stays an option to verify, not a requirement.
- A built-in demo login and prospect access with their own email are revisited when prospects need to play on their own.
- Superset is out of scope for the current prospects; the in-app dashboards are used.
