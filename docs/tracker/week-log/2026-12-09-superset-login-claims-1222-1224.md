# 2026-12-09 — Superset sign-in: one account per person, verified email only (#1222, #1224)

Both came out of the review of #1219 (the sign-in refresh of name and email). They sit in the same two functions of `docker/superset/superset_config.py`, so they ship together.

## Owner decisions (2026-12-09)

- **Unverified email at first sign-in:** create the account with no email (Flask-AppBuilder's own `<login name>@email.notfound` placeholder); do not refuse the sign-in.
- **Login-name change:** find the account by the subject marker, then rename its username to the new login name.
- **Existing duplicates:** no automatic merge; an operator removes the old account.

## Done

- **#1224:** `oauth_user_info` passes the email on only when `email_verified` is exactly `true`. A missing claim, `false`, `null`, the string `"true"` or `1` all count as unverified. The refresh already ignores an empty email, and Flask-AppBuilder 5.0.2 already stores its placeholder for a new account with none, so no other code changed. The log line carries the opaque subject only.
- **#1222:** `auth_user_oauth` first asks which account the subject already has (`find_role("owsub:<subject>")` then the role's `user` list: one indexed lookup on the unique role name, through the same call the sign-in already uses to set the marker). The parent login is then given that account's username, and the account is renamed afterwards in a savepoint, like the email, so a name taken by another login in between does not fail the sign-in.
- **Refused:** a login name held by an account that carries a different subject's marker.
- **Adopted:** an account with no marker (it has not signed in since #799), as before.
- **Duplicates:** two accounts with the same subject do not fail the sign-in; the one named like the login is used, else the most recent sign-in, and both ids are logged.

## Security review (2026-12-09)

`security-reviewer` on the worktree diff: no account takeover, no widening of reporting access and no new log leak. Two medium findings, both fixed and tested:

- **Placeholder email left behind by a rename.** `<login name>@email.notfound` is unique, so after a rename it would block the next person given the old login name. The rename now rewrites the placeholder in the same savepoint.
- **An unmarked account could be adopted whatever roles it held.** That is how Flask-AppBuilder has always matched by name, but it let a Zitadel user named like the bootstrap `admin` have the Admin role replaced from their claims. An unmarked account is now adopted only when every role on it is one this sign-in hands out; otherwise the sign-in is refused and logged by account id.

Recorded in the runbook as limits, not fixed: a name stays reserved until its old holder signs in again, two people swapping names refuse each other, and a stored email is never cleared when it later becomes unverified.

## Found on the way

- Login names are unique per Zitadel organisation, but Superset's username is global. Before this change a person in one organisation with the same login name as a person in another signed in to that person's account (tenant binding rewritten, saved work left in place). The refusal above closes it; the person who is refused cannot use Superset until usernames are made unique (#1303).
- The per-user erase command finds accounts by the subject marker, so on a duplicated person it removes both accounts. That is right for erasing a person and wrong for removing just the old duplicate; the runbook says so.
- `ab_role.name` is 64 characters and `ab_user.username` 128 in Flask-AppBuilder 5.0.2. Zitadel subjects are 18 digits, far below either.

## Tests

`docker/superset/test_login_refresh.py`, in the Superset image: verified, unverified and non-boolean claims; the placeholder at creation through the real Flask-AppBuilder `auth_user_oauth`; the stored email untouched at refresh; the rename, refusal, adoption and duplicate cases; the end-to-end `auth_user_oauth` with the parent stubbed; and a real SQLite session showing a name taken after the lookup undoes only the rename.

## Not done

- Unique usernames across organisations (#1303).
- Merging an existing duplicate automatically.
- Running this against a live Superset sign-in: the unit tests stub the parent login. Stage 2 is off.
