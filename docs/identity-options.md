# Choosing how OpenWind signs people in

OpenWind does not store passwords or run a login page of its own. People sign in through an OpenID Connect
(OIDC) identity provider, and OpenWind trusts the tokens it issues. This page says what you can run today,
what is untested, and what is not built, so you can pick for a laptop demo, a presentation, or a real
deployment. Last reviewed 2026-12-09.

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

| Option                                                                       | Status                                                                 | Good for                                                             | What to know                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Self-hosted Zitadel** (what `setup.sh` starts)                             | **Supported and tested.** Pinned to v4.20.6                            | A laptop, a single demo or presentation server, a real deployment    | Full feature set: sign-in, sandbox provisioning, user deletion, org-chart metadata. About 1 GB of RAM for Zitadel and its database. Runs fully offline on a laptop.                                                                                                                 |
| **Zitadel Cloud** (your own instance)                                        | **Expected to work, not verified.** Configuration only, no code change | A demo or hosted box where you would rather not run Zitadel yourself | See below. Needs internet at the demo.                                                                                                                                                                                                                                              |
| **Another OIDC provider** (Keycloak, Authentik and others)                   | **Not supported yet**                                                  | Nothing today                                                        | OpenWind reads two Zitadel-specific claims (organisation and roles) and calls Zitadel's administration API for provisioning. A provider-neutral layer is planned, not built; the requirements are written down in `docs/specs/identity-provider-requirements.md` once it is merged. |
| **Built-in demo login** (sign in with an emailed code, no external provider) | **Not built**                                                          | Letting a prospect play with their own email address                 | A real feature: OpenWind would sign its own tokens and accept them only for sandbox tenants. Owner decision 2026-12-09: revisit it when prospects need playground access, not for presentations.                                                                                    |

### Zitadel Cloud, what to check before relying on it

Pricing and limits as read from the vendor's pricing page on 2026-12-09; check the page again before you plan:
the free plan is $0 with unlimited users and organisations and 100 daily active users, in the EU, US, Switzerland or
Australia; the Pro plan is $100 a month for 25,000 daily active users and is the plan that lists a custom domain.

To use it, set the Zitadel settings (`ZITADEL_URL` or the issuer, JWKS and introspection URLs, and the client ids) to
the Cloud instance, and create a service account for provisioning. These parts have **not** been run against a Cloud
instance, so test them before a demo:

- the service account can create and delete organisations and users, and grant roles on the OpenWind project;
- the OpenWind project, its roles (`admin`, `agent`, `user`) and the web application exist in the instance, with the
  right redirect URIs (the setup script creates them on a local instance, not on Cloud);
- a sandbox can be created end to end and a seeded account can sign in;
- a laptop on the venue's network can reach the instance.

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
