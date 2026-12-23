# ADR-030: Department Roles — Where They Come From, How They Are Checked, and What a Module Declares

**Status:** Accepted (owner, 2026-12-23: approval is acceptance; [decision comment](https://github.com/TinyPhi/OpenWind/pull/1464#issuecomment-8003441306)), with [owner's answers](https://github.com/TinyPhi/OpenWind/pull/1464#issuecomment-7998355606). Drafted 2026-12-23 at the owner's instruction. Nothing here is built yet.
**Date:** 2026-12-23
**Deciders:** Project owner
**Tracking issue:** #1463 (number claimed there)
**Related to:** ADR-006 (per-workflow ownership and admin model), ADR-004 (config-first modules), ADR-020 (module ownership model and the catalogue), ADR-005 (core and optional modules)
**Supersedes:** —
**Superseded by:** —

---

## Context

### Problem

A workflow stage can be gated to a department. `vendor-approval` ships three such roles (`it_security`, `legal`, `finance_approver`) next to `agent`, and the inspection module spec needs a supervisor split of the same kind. On 2026-12-23 the owner sanctioned this: department roles, held alongside `agent`, are the intended way to gate a stage, and ADR-006's "no custom module roles" line is historical.

That decision left four things unanswered:

1. **How a role reaches a tenant.** Nothing in OpenWind creates or checks a department role. A module's README is the only guide.
2. **Whether a role name is checked.** A transition's role names are free text. A name no one holds, or a typo, makes the transition unreachable, silently, and it shows only when somebody tries to act.
3. **How an admin finds out which roles a module expects.** There is no screen for it.
4. **Where a module's other needs from a tenant live**, such as a per-tenant capability setting, and whether a module declares them.

### What exists today (verified 2026-12-23)

| Topic                     | Today                                                                                                                                                                                                                                                                   | Where                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Source of roles           | Identity-provider project roles, carried in the token claim `urn:zitadel:iam:org:project:roles` and held per organisation as `roles: string[]`                                                                                                                          | `packages/auth/src/types.ts`, `claims.ts`                  |
| Reading roles             | `listProjectRoles()` takes no organisation, so the role list is project-wide. It returns an empty list when the management token or project id is missing. `readUserRoles(orgId)` returns each user's roles for one organisation, with a `complete` flag, paged (#1410) | `packages/auth/src/zitadel-management.ts`                  |
| Creating roles            | No code in OpenWind creates a project role. `authorizeUser` and `ensureSandboxUserRoles` grant roles to users, and the sandbox grants only `admin`, `agent` and `user`                                                                                                  | `packages/auth/src/zitadel-management.ts`                  |
| A role list for the UI    | `GET /platform/roles`, admin only. It falls back to `admin`, `agent`, `user` when the project's roles cannot be read                                                                                                                                                    | `apps/api/src/routes/platform/roles.ts`                    |
| Use in a transition       | `allowedRoles` on each transition; the engine rejects an actor who holds none of them. An empty list means no role restriction                                                                                                                                          | `packages/workflow-engine/src/engine.ts`                   |
| Where the names are typed | The canvas route accepts a plain string array, with no check against any role list                                                                                                                                                                                      | `apps/api/src/routes/workflows/canvas.ts`                  |
| What a module declares    | A catalogue entry has a slug, name, description, version, `isSystem`, `minPlan` and `category`. Nothing about roles or settings                                                                                                                                         | `packages/db/src/module-catalog.ts`                        |
| Tenant settings           | `tenant_settings` holds the default timezone. Other settings are one column each on a workflow table (`allow_state_override`, `max_child_depth`) or keys in the free JSON `tenants.config`                                                                              | `packages/db/src/schema/platform.ts`, `workflow-engine.ts` |

## Decision

### Decision 1 — A department role is a condition on a transition, and nothing more

A transition may name a department role in `allowedRoles` next to `agent` and `admin`. The role decides who may perform that transition. It is not an access grant: this ADR gives a role no access to a record, and access stays as ADR-006 and the access model say.

### Decision 2 — Roles are created and granted in the identity provider, not in OpenWind

A department role is a project role. The role list is project-wide (`listProjectRoles()` takes no organisation), and a person's grant is per organisation. Creating the role and granting it to people is an identity-provider act, done by platform staff on a managed deployment and by the operator on a self-hosted one. OpenWind does not create, rename or grant roles, except for the sandbox's three.

The alternative, creating roles from OpenWind through the management client at module install, gives OpenWind more power over the identity provider and ties roles to it. That conflicts with keeping the identity provider replaceable (issue #1456). It is not decided against for ever: the trigger to revisit is a managed deployment where role creation by platform staff becomes the bottleneck.

### Decision 3 — A transition may name only roles the project defines

When a workflow is saved through the canvas route or a transition route (`create-transition.ts` and `update-transition.ts` under `apps/api/src/routes/workflows/transitions/`), each name in `allowedRoles` is checked against the project's roles. An unknown name is refused with a typed error that names the role. A role the project defines but nobody in this organisation holds yet is **accepted**, with a warning in the response, because the admin may grant it afterwards.

When the project's roles cannot be read (the management token or project id is missing, or the identity provider is unreachable, so the list is empty), the check is skipped and the response says the roles are unverified. A save is never blocked by an outage, and the fallback list of `/platform/roles` is never treated as the project's real roles.

Module seed SQL, and a solution pack once ADR-022 Amendment 2 is built, write role names without going through the API, so a refusal is impossible there. For those, Decision 4's screen is the check: it shows a role the project does not define.

### Decision 4 — The module page shows the roles in use, with a status for each

For each workflow an organisation has installed, an admin screen lists the distinct role names its transitions use, how many people in this organisation hold each (from `readUserRoles`, honouring `complete`), and a status: defined and held; defined and held by nobody; not defined in the project; or unverified. It is derived from the installed configuration, not from a declaration, so it also catches a typo in a seed and cannot drift from the seed. It is admin-only and adds no table.

### Decision 5 — Installing a module is not blocked by missing roles

A module installs whether or not its roles exist. The install response lists the roles its workflow uses that are not defined or not held, and Decision 4's screen shows them. Blocking the install would force identity-provider work before a module can even be tried, and would break the sandbox.

### Decision 6 — No module manifest yet

A catalogue entry keeps the fields it has. Declaring required roles or settings in it would duplicate what the seed already says and drift unless a test tied them together. Decision 4 gives an admin the same information without a second declaration. A manifest waits for a trigger: the Templates page needs a role list before a module is installed, or a second module needs to declare a setting.

### Decision 7 — Where a new capability setting lives

A new tenant-wide capability setting is a typed column on `tenant_settings`, one row per tenant, tenant-scoped like every tenant table. A per-workflow setting is a column on the workflow table, as `allow_state_override` and `max_child_depth` are. The free JSON `tenants.config` is not used for a new capability setting, because it is untyped and a key added there has no migration to review. Existing keys stay where they are. The first setting to follow this is the SMS switch of ADR-025 Amendment 1.

## Alternatives considered

| Option                                   | What it changes                                                             | Why not chosen now                                                                                            |
| ---------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A. Validate on save                      | A transition may name only project roles                                    | Chosen (Decision 3)                                                                                           |
| B. A role registry in OpenWind           | A table of role names per tenant, synced from the identity provider         | A second source of truth next to the identity provider, and costlier to move if the identity provider changes |
| C. A manifest declares required roles    | The catalogue entry lists roles and settings; the Templates page shows them | Duplicates the seed and drifts; Decision 4 gives the same information. Revisit on the Decision 6 trigger      |
| D. Create roles from OpenWind at install | The management client creates project roles when a module is installed      | More power over the identity provider, and ties roles to it (Decision 2)                                      |

## Consequences

- **Build work, none of it started:** the check in the canvas route and its typed error; a read of the project's roles and of an organisation's role holders for the module page; the admin screen and its text in every locale; the install response. No migration.
- **Tests:** an unknown role is refused at save; a defined role held by nobody is accepted with a warning; an unreadable project list allows the save and reports unverified; the fallback list is never used as truth; the module page lists only the signed-in organisation's holders (a tenant-isolation test); a seed with a typo shows as not defined.
- **Security:** the new read lists who holds which role across an organisation, which is personal data. It is admin-only and scoped to the caller's organisation, and the build gets `/security-review`.
- **The inspection module** documents its supervisor and worker roles in its README and uses the module page, as a department role of any module does. It adds no role of its own to the engine.
- **Risk:** the check is only as current as the project-role read. It is cached for five minutes (`CACHE_TTL_MS` in `packages/auth/src/zitadel-management.ts`), so a role created a moment ago may be refused for up to five minutes, and an admin can be told to try again after that.
- **Risk:** the role list is project-wide, so a role created for one customer appears in every organisation's check and in `GET /platform/roles` (Q-4).

## Open questions

**Q-1: should Decision 3's refusal of an unknown role be relaxed to a warning?** Status: answered (owner, 2026-12-23). No: keep the refusal, as Decision 3 says. Such a role can never be held by anyone, so the transition would certainly be unreachable. A warning is right only for a role that is defined but not yet held, which Decision 3 already accepts.

**Q-2: is anything other than a transition's `allowedRoles` in scope?** Status: answered (owner, 2026-12-23). No. This ADR covers transitions, where an unreachable stage is silent; a role named elsewhere (the vendor-approval install takes notify targets by role name) is a separate, smaller check, raised when a module needs it.

**Q-3: is Decision 6 right to leave the manifest out?** Status: answered (owner, 2026-12-23). Yes, as Decision 6 says. A manifest is cheap to add once the Templates page needs a role list before a module is installed, or a second module needs to declare a setting, and a second declaration of what a seed already says is a standing cost until then.

**Q-4: should role names be generic, or should the check and the list be limited to the caller's organisation?** Status: open. Owner: the project owner. Trigger: before the first role is created for one customer only. Roles are project-wide, so a role named for a customer (`acme_legal`) would show in every organisation's role list and pass every organisation's Decision 3 check, a small cross-tenant leak of a name, and a typo could land on another customer's role. Recommendation: a naming rule, that a role names a function (`legal`, `finance_approver`) and never a customer, which also follows the project's rule against customer names in shared documents; limiting the list by organisation waits until one project serves customers whose role names must differ.
