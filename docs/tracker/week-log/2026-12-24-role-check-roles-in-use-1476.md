## 2026-12-24 — role check on workflow save and a roles-in-use screen (#1476)

**Session type:** Feature
**PR:** the one that carries this file
**Branch:** `feat/PLAT-1476-role-check-module-roles`

ADR-030 Decisions 3 to 5: a transition may only name a role the identity provider's project defines,
an install says which of its roles nobody can use yet, and an admin can see each workflow's roles with
who holds them.

### Done

- `apps/api/src/lib/project-role-check.ts`: reads the project's roles and one organisation's holders,
  names a role held, held by nobody, not defined or unverified, and refuses undefined names.
  An empty project role list means unreadable (`listProjectRoles` returns `[]` on any failure), so the
  `/platform/roles` fallback list is never used as the project's roles.
- `apps/api/src/lib/workflow-roles-report.ts`: the roles in use per workflow, derived from the installed
  transitions, for the whole tenant or for one module.
- `PUT /workflows/:id/canvas`: loads the directory before the transaction, checks the names this save adds
  before the first write, returns `422 UNKNOWN_PROJECT_ROLE` or `meta.roleCheck`.
- `POST /modules/:slug/install`: adds `roles` to the `201` body; never blocks.
- `GET /admin/workflow-roles` (admin-only) and the "Roles in use" panel on the Templates page, with notices
  after a canvas save and after an install. Strings in all 11 locale files.

### Good to know

- **Reading of Decision 3.** It says each name in `allowedRoles` is checked. I check the names a save
  adds, so a workflow that already carries an undefined role can still be saved for an unrelated edit;
  checking every name would block that edit on a problem the admin did not just create. Say so if the
  stricter reading is wanted.
- The standalone transition routes and `routes/platform/users.ts` still take any role name. Decision 3 names
  the canvas save only.
- The role list is cached for 5 minutes, so a role created a moment ago may be refused; the message says so.
- Unit tests mock the identity provider at the `zitadel-management` wrapper, as the other API tests do. The
  isolation test uses real Postgres and mocks only the identity provider.

### Review

- `/security-review`: no finding at confidence 8 or higher.
- `/review medium`: fixed two. The check now looks only at the transitions the save writes (a transition
  the write path ignores can no longer fail the save), and the install's role summary gives up after 4
  seconds and reports the roles as unverified, so a slow identity provider cannot hold back an install that
  has already committed.
- Declined: the holder read on every save (the warning needs it, and it is cached for 5 minutes), an empty
  project role list reading as unreadable (that is `listProjectRoles`' existing contract, so it stays
  out of this change), the 422 body carrying `meta.roles` (`fetchWithAuth` already reads `meta`), and
  a route-specific rate limit (the shared tenant limit applies to `/admin/*`).

### Verification

- API: `tsc`, `eslint --max-warnings=0`, and the canvas, role-check and modules unit tests pass.
- Isolation: `workflow-roles`, `canvas` and `members-route` isolation tests pass against a disposable Postgres.
- admin-ui: `tsc`, `eslint`, the panel, client and locale tests pass.
