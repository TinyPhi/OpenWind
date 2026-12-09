# 2026-12-09 — #1301: `--grant-roles` never granted anything to a sandbox account

Ran Zitadel's authorization calls live against a throwaway v4.20.6 (a project with the admin, agent and user roles, an organisation holding the project grant, one user):

1. `CreateAuthorization` for a fresh user: 200.
2. The same call again: 409 `already_exists` "User grant already exists".
3. A different role for the same user, project and organisation: also 409, and the role is **not** added.
4. `ListAuthorizations` with `{"filters":[{"inUserIds":{"ids":[...]}}]}` returns each authorization with its project, organisation and `roles[].key`; `UpdateAuthorization` with `{id, roleKeys}` replaces the role set (200).

`authorizeUser` goes through `provisioningPost`, which treats any conflict as success. That is right for a freshly created account, and wrong for the CLI: sandbox accounts are created with the `user` role, so granting `agent` or `admin` always hit case 3 and printed "granted". The issue expected an "already granted" message; the real defect was that nothing was granted.

Fix: `ensureUserRoles` in `packages/auth` creates the authorization; on a conflict it lists the user's authorizations, picks the one for this project and organisation, and updates it with the roles it holds plus the missing ones (no update when nothing is missing). The role allowlist is the same as `authorizeUser`'s. The CLI uses it. Provisioning keeps `authorizeUser`.

Can it fail: removing the "nothing missing" shortcut fails the test that expects no update. What was not done: the function itself was not run against the live Zitadel (it needs the provisioning service-account key); the four request shapes above were, with curl, and the unit tests drive the function with those shapes.

**CI follow-up.** CodeQL flagged the "no matching authorization" log line as logging data from the process environment: its context carried the project id, which comes from `ZITADEL_PROJECT_ID` or `ZITADEL_AUDIENCE`. The id is not a secret, but the logs identify the case by user and organisation anyway, so `ensureUserRoles` no longer logs the project id.
