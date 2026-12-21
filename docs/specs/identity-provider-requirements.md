# What OpenWind needs from an identity provider

> A requirements inventory read from the code, so OpenWind can later run against any OIDC provider
> (Zitadel today) through a narrow, provider-neutral layer. Not a decision: choosing a provider, or
> the shape of the layer, is an ADR the owner writes.

status: draft
created: 2026-12-09

Related: [ADR-001](../decisions/ADR-001-multitenancy.md) (tenancy), [ADR-022](../decisions/ADR-022-sandboxing.md)
(sandbox orgs), [org-directory](org-directory.md), [multi-org-sandbox](multi-org-sandbox.md),
the tenant-purge identity cleanup design (PR #1322; what Zitadel keeps after a deletion).

Every row below cites the file it was read from, on `main` at the time of writing. "Standard" means plain
OIDC or OAuth 2.0; "Zitadel-specific" means a name, endpoint or behaviour another provider will not have.

---

## §G Goal

OpenWind depends on an identity provider (IdP) in four ways: people sign in, the API trusts the tokens
they carry, an operator provisions and removes organisations and users, and a few features read
profile data back. This lists each need once, says which part is standard and which is not, and ends with
the order a provider-neutral layer could be built in, smallest step first.

About 110 files mention Zitadel. The real seam is far smaller: `packages/auth` (12 files), a claim read
repeated in about 15 places in `apps/admin-ui`, the sandbox and purge workers, the org-directory importer, and one
tenant column.

## §R Requirements by capability

Priority: **M** = OpenWind does not work without it; **S** = a shipped feature needs it; **C** = convenience
or demo only.

### A. People sign in (browser)

| #   | Need                                                                                                                                      | Pri | Standard?                                               | Read from                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | --- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| A1  | OIDC authorization-code flow for a single-page app, with refresh and silent renew (`offline_access`), logout, `userinfo`                  | M   | Standard                                                | `apps/admin-ui/src/authProvider.ts` (oidc-client-ts, `loadUserInfo`, `automaticSilentRenew`) |
| A2  | A login page the IdP hosts or that OpenWind redirects to, usable on a phone                                                               | M   | Standard                                                | `login.tsx` calls `signinRedirect`                                                           |
| A3  | Forced re-login on demand (`prompt=login`) for the login button; none for the org-handoff link                                            | S   | Standard                                                | `pages/login.tsx:166,197`                                                                    |
| A4  | Several OpenWind organisations on one IdP instance, each with its own users, and a way to land on the right one (`/login?org=<loginKey>`) | S   | The key is OpenWind's; org-scoped login is IdP-specific | `platform-admin/login-link.ts`, `tenants.login_key` (migration 0162)                         |

### B. The API trusts a token

| #   | Need                                                                                                 | Pri | Standard?                                                        | Read from                                                                  |
| --- | ---------------------------------------------------------------------------------------------------- | --- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| B1  | Verify an access token locally: signature from the IdP's JWKS, `iss`, `aud`, expiry                  | M   | Standard (RFC 7519)                                              | `packages/auth/src/jwks.ts` (`jose`, `ZITADEL_JWKS_URL`)                   |
| B2  | Ask the IdP whether a token is still live (introspection) for sensitive operations, cached 60 s      | S   | Standard (RFC 7662); the endpoint path is `/oauth/v2/introspect` | `introspection.ts`, `middleware.ts:937`                                    |
| B3  | A second, "acting person" token whose `iat` is no older than 15 minutes, next to a partner API key   | S   | Standard claims                                                  | `dual-identity.ts` (`ACTING_PERSON_TOKEN_MAX_AGE_MINUTES`)                 |
| B4  | Accept tokens from a **second, external issuer** for partner keys, with the org claim read by issuer | C   | Standard; claim name per issuer                                  | `dual-identity.ts` (`ORG_CLAIM_NAME_BY_EXTERNAL_ISSUER`, default `org_id`) |
| B5  | Reach the IdP by an internal address while its public address is the issuer (a `Host` override)      | C   | Deployment detail                                                | `ZITADEL_JWKS_URL`, `ZITADEL_INTROSPECTION_URL`, `introspection.ts`        |

### C. Claims OpenWind reads

| #   | Claim                                                                            | Used for                                                                                         | Standard?                                                                                      | Read from                                                                                                            |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| C1  | `sub`                                                                            | The user id. Stored as text in `created_by`, `assigned_to`, `tenant_users.user_id`, audit actors | Standard                                                                                       | everywhere; ids are Zitadel's numeric strings                                                                        |
| C2  | **Organisation id**                                                              | Resolves the tenant: `lookupTenantIdByOrgId` against `tenants.zitadel_org_id` (unique)           | **Zitadel-specific**: `urn:zitadel:iam:user:resourceowner:id` (`org_id` for the external path) | `jwks.ts:303`, `middleware.ts:745,1111`, `types.ts`                                                                  |
| C3  | **Roles**                                                                        | `admin`, `agent`, `user`, `platform_admin`: an object keyed by role name                         | **Zitadel-specific**: `urn:zitadel:iam:org:project:roles`                                      | `jwks.ts:288,314,348`, `types.ts`; read again in 15 admin-ui places (`layout.tsx`, `users.tsx`, `settings.tsx`, ...) |
| C4  | Email, given and family name                                                     | Display, mentions, notification addresses, Superset                                              | Standard                                                                                       | `authProvider.ts` scopes `profile email`                                                                             |
| C5  | Scopes `urn:zitadel:iam:org:project:roles`, `urn:zitadel:iam:user:resourceowner` | Ask Zitadel to put C2 and C3 in the token                                                        | Zitadel-specific                                                                               | `authProvider.ts:41`                                                                                                 |
| C6  | Audience scope `urn:zitadel:iam:org:project:id:<id>:aud`                         | A service token the notification service accepts                                                 | Zitadel-specific                                                                               | `notification-outbound-auth.ts:87`, `outbound-dispatch.ts:84`                                                        |

### D. Tenancy and organisations

| #   | Need                                                                                                                                                | Pri | Read from                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ------------------------------------------------------------ |
| D1  | A stable organisation id per OpenWind tenant, in the token, mapped through one unique column. Production **fails closed** (404) for an unmapped org | M   | `tenants.zitadel_org_id`, `middleware.ts:1111-1150`          |
| D2  | One IdP organisation per sandbox, created and deleted programmatically                                                                              | S   | `sandbox-provisioning-worker.ts`, `sandbox-delete-worker.ts` |
| D3  | A project (OpenWind's application) shared into each organisation, with the roles in §C granted to its users                                         | S   | `grantProjectToOrg`, `authorizeUser`                         |

### E. Operator actions through the IdP's management API (all through `packages/auth/src/zitadel-management.ts`)

| #   | Operation                                                                                            | Used by                                                  | Zitadel API today                                                                                                    | Pri           |
| --- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------- |
| E1  | Create organisation; delete organisation (cascades to its users)                                     | Sandbox create, rollback, delete; post-purge cleanup     | `POST /v2/organizations`, `DELETE /v2/organizations/{id}`                                                            | S             |
| E2  | Create a user with a password, a verified email and a chosen username; report a name conflict        | Sandbox seeding                                          | `POST /v2/users/human` (409 `code 6` on a duplicate)                                                                 | S             |
| E3  | Delete a user                                                                                        | Per-user GDPR erasure                                    | `zitadel.user.v2.UserService/DeleteUser`                                                                             | M for erasure |
| E4  | Grant and add roles to a user on the project                                                         | Sandbox seeding, demo persona roles                      | `AuthorizationService/CreateAuthorization` on `main`; `ListAuthorizations` and `UpdateAuthorization` come with #1327 | S             |
| E5  | List a project's roles; list an organisation's users; users holding a role; a user's roles; one user | Users page, assignee pickers, notifications              | `/management/v1/projects/.../roles`, `/users/_search`, `/users/grants/_search`                                       | S             |
| E6  | Read and write per-user metadata: `manager_id`, `department`, `title`                                | Org directory (the org chart is built from IdP metadata) | `UserService/SetUserMetadata`, `ListUserMetadata`                                                                    | S             |
| E7  | List machine-user keys and their expiry                                                              | A key-expiry alert                                       | `UserService/ListKeys`                                                                                               | C             |

### F. Machine identities

| #   | Need                                                                                                                | Pri     | Read from                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------- |
| F1  | A service account that gets a management token with the OAuth JWT-bearer grant (a signed assertion from a key file) | M for E | `zitadel-management.ts:318` (`ZITADEL_SERVICE_ACCOUNT_KEY`) |
| F2  | A second, narrower service account for provisioning                                                                 | S       | `ZITADEL_PROVISIONING_SERVICE_ACCOUNT_KEY`                  |
| F3  | A client-credentials style token for OpenWind to call the notification service                                      | S       | `notification-outbound-auth.ts`                             |
| F4  | Partner API keys are OpenWind's own (hashed in the database). They are **not** an IdP feature                       | n/a     | `middleware.ts` (`hashApiKey`)                              |

### G. Things OpenWind does itself, so the IdP need not

Platform-admin step-up MFA (an e-mailed code, `platform-admin-mfa.ts`), API keys and their scopes, rate
limits, the audit log, tenant status and IP allow-lists, the role checks (they read C3 but decide in OpenWind).

### H. Deletion and privacy

| #   | Need                                                                                                                                                                                                                                   | Read from                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| H1  | Deleting a user or organisation must stop the person signing in and being served. It is **not** an erasure: Zitadel's event history keeps the earlier name, e-mail, phone and, for a user, the password hash (checked live on v4.20.6) | the tenant-purge identity cleanup design (PR #1322), finding F1 |
| H2  | Sensitive values (the WhatsApp phone number) are kept in OpenWind, not in the IdP profile                                                                                                                                              | owner decision D3, same design                                  |

### I. Optional modules that also use the IdP

Superset single sign-on (OAuth with the org and role claims) is an optional module and out of scope for the
current prospects. It reads C2 and C3 and takes the subject as its username (#1303).

## §F Findings

**F1. The sign-in and token side is nearly standard.** A1, A2, B1, B2, C1 and C4 work against any OIDC
provider. The Zitadel-specific part of that half is two claim names (C2, C3), three scope strings (C5, C6)
and the introspection path.

**F2. The management side is the hard part.** E1 to E6 are one provider's API. A generic OIDC
provider has no portable equivalent, so a provider-neutral layer cannot promise them; it has to declare which
it supports.

**F3. Tenancy rests on one IdP-specific concept: the organisation.** D1 maps a token to a tenant through an
organisation id. A provider with no organisations needs another source for the tenant (a claim, a domain, a
group, or OpenWind's own table).

**F4. The role claim is read in about 18 places.** Three in `packages/auth`, 15 in the UI, each parsing the same
Zitadel object by hand. That is the cheapest thing to centralise and the largest single source of coupling.

**F5. The demo path needs E1, E2 and E4.** The sandbox gives every prospect a fresh organisation with seeded
accounts. Any provider that cannot create organisations and users with passwords by API needs a different
sandbox mechanism.

## §V What a provider-neutral layer would have to offer

Three small interfaces, each with its own adapter (Zitadel is the first), chosen by configuration:

1. **Token verification** (A, B, C): verify a bearer token, return `{ subject, orgId, roles[], email, name }`. The
   adapter owns claim names, scopes, the JWKS and the introspection call. Today's `AuthContext` is already
   most of this.
2. **Directory administration** (E, F): `createOrg`, `deleteOrg`, `createUser`, `deleteUser`, `grantRoles`,
   `listUsers`, `getMetadata`, `setMetadata`, each optional. An adapter advertises what it supports and OpenWind
   turns off what it cannot do (sandbox creation, the org chart import, per-user deletion) instead of failing.
3. **Browser login configuration** (A): issuer, client id, scopes and the claim mapping the UI needs, served from
   one place so the UI stops hard-coding Zitadel's names.

## §T Suggested order (each step ships alone and changes no behaviour)

| id  | task                                                                                                                                                                                               | size            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| T1  | One `getRoles(claims)` and one `getOrgId(claims)` helper in `packages/auth` and one in the UI; replace the 18 hand-parsed reads. Claim names move into configuration with Zitadel's as the default | small           |
| T2  | Move the `urn:zitadel:...` scope strings and the introspection path into the same configuration                                                                                                    | small           |
| T3  | Put the 14 management functions behind a `DirectoryAdmin` interface with a Zitadel adapter and a "not supported" adapter; callers ask `supports("createOrg")`                                      | medium          |
| T4  | Rename the tenant column and the env vars to provider-neutral names (a data migration, with a compatibility alias)                                                                                 | medium          |
| T5  | A conformance test suite an adapter must pass: sign in, tenant resolution, role mapping, the management operations it claims, deletion                                                             | medium          |
| T6  | Decide the sandbox mechanism for a provider with no organisations API (own table of demo logins, or a documented manual step)                                                                      | needs the owner |

T1 and T2 are safe to do now: they remove duplication whichever provider is chosen.

## §E Evaluating a candidate

Score each row of §R as **meets / partly / does not / not applicable**, with the evidence. A candidate with all of
A and B and C met, a tenant source for D1, and the operations of E1 to E4 either met or replaced can host the demo path.
Unmet E rows only cost features that are listed as optional in §V.

### Candidate: authNexus (the owner's sibling project, evaluated 2026-12-09 from its source; not run)

**What it is.** A FastAPI and React portal that fronts a Zitadel instance. It is **not an identity provider**:
every login, token and key comes from Zitadel behind it. It adds (a) a "virtual OIDC provider" that
relays `authorize`, `token`, `jwks` and `userinfo` to Zitadel and rewrites the Zitadel address in the JSON it
returns, (b) its own login screen that drives Zitadel's Session API v2, and (c) an admin UI over Zitadel's
management API for organisations, users, projects, roles, applications, branding and audit logs.

| Area                                         | Result                                                                                                                                                                                                                                                                                                                                                                                                             | Evidence                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| A. People sign in                            | **Partly.** It serves OIDC discovery, authorize, token, userinfo and JWKS; the login screen takes the password through its own backend and relays it to Zitadel                                                                                                                                                                                                                                                    | `backend/main.py:198-360, 1167`, `auth.py:89` |
| B1. Verify tokens                            | **Does not, as written (inferred from reading the code; not confirmed with a real token against the gateway's discovery document).** Discovery advertises the gateway as the issuer, but the tokens are Zitadel's and signed by Zitadel, so their `iss` is Zitadel's. The address rewrite works on JSON text, not inside a signed token. A verifier that checks `iss` against the gateway's discovery rejects them | `main.py:198-220, 277-340`                    |
| B2. Introspection                            | Not provided by the gateway; clients would call Zitadel directly                                                                                                                                                                                                                                                                                                                                                   | no route                                      |
| C. Claims                                    | Passes Zitadel's through. It does not map them to a neutral shape. OpenWind already accepts its `org_id` claim on the external-issuer path                                                                                                                                                                                                                                                                         | `dual-identity.ts`                            |
| D. Tenancy                                   | Same Zitadel organisations                                                                                                                                                                                                                                                                                                                                                                                         | `ZITADEL_ORG_ID` in its config                |
| E. Management                                | **Meets a large part, for Zitadel only.** An admin UI for organisations, users, projects, roles, apps                                                                                                                                                                                                                                                                                                              | `admin_service.py`, `frontend/src/components` |
| H. Privacy                                   | Does not store passwords (a relay). It does handle them in transit through its backend, which a hosted Zitadel login page would not                                                                                                                                                                                                                                                                                | `FLOW_OVERVIEW.md`                            |
| "Swap the provider without changing clients" | **Not met.** The login relay uses Zitadel's Session API, the admin service uses its management API, and the claims are Zitadel's. Replacing Zitadel means rewriting those, not configuring them                                                                                                                                                                                                                    | `auth.py`, `admin_service.py`                 |
| Hosting                                      | Adds a service (API, UI, its own Postgres) to a Zitadel that must still run. It does not make hosting simpler                                                                                                                                                                                                                                                                                                      | `docker-compose.yml`                          |

**Maturity.** About 1,900 lines of Python and a React app; no tests; the code carries development defaults (a fallback signing secret, a wildcard CORS fallback, request and token-response logging) that must go before any use outside a laptop. Secrets handling in the project folder needs a separate check by its owner.

**Where it could help.** (1) As the prospect-facing admin console over Zitadel, in place of Zitadel's own console, if
that console is what makes demos awkward. (2) As a source of ideas for the neutral layer: its separation of "the
issuer clients see" from "the IdP behind it" is the right instinct, but it belongs in OpenWind's own token-verification
adapter (§V.1), where `iss` is checked, not in a proxy.

**Verdict.** Not a replacement for Zitadel and not a path to a provider-neutral OpenWind. Treat it as an optional
Zitadel front end, and do the neutral layer inside OpenWind (§T).

## §B Open questions for the owner

| id  | question                                                                                                                                                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Is the goal "OpenWind runs against any OIDC provider" (the sign-in half, T1 and T2, nearly free) or also "and provisions organisations and users in it" (the management half, T3, a real interface)? |
| Q2  | For a provider with no organisations, where does the tenant come from? A claim, an e-mail domain, or OpenWind's own table of logins?                                                                 |
| Q3  | For demos: is a built-in, self-contained demo login acceptable (no external IdP at all), keeping the real IdP for hosted customers?                                                                  |

**Owner decision (2026-12-21), on #1333 Q1:** Zitadel only for now. The work stops at T1 (the claim helpers, #1336). T2 and later wait for a customer who needs another provider, and need an ADR first. Q1 to Q3 above stay unanswered until then. The authNexus conclusion stays marked as inferred.
