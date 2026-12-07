# 2026-12-07 — Live Zitadel check of the sandbox password and conflict handling (#915, T5)

Closes the one deferred item of the multi-org sandbox Phase 1. Nothing in provisioning depended on it; both behaviours had only been reasoned about.

## How

A throwaway Zitadel **v4.15.1** (the version in `scripts/zitadel-compose-template.yml`) with its own Postgres, default instance settings and a bootstrap machine user, run in two containers and removed afterwards. The script extracted `generateSandboxPassword` and `isConflictResponse` verbatim from the repo source and called `POST /v2/organizations` and `POST /v2/users/human` with the same request bodies the code sends. Nothing touched a real instance.

## Result

- **Password.** Default complexity policy: min length 8, upper, lower, number, symbol. 60 of 60 generated passwords were accepted. A weak control (`abc`) was refused with 400 "Password is too short", so the policy is genuinely enforced and the 60 are a real pass.
- **Conflicts.** A duplicate org name answers 409 with `{"code":6,"message":"Organisation's name or id already taken"}`; a duplicate username, in the same org or another, answers 409 with `{"code":6,"message":"User already exists"}`. `isConflictResponse` is true for both, through the 409 branch. The `code: 6` and `already exists` branches were not exercised, because Zitadel never answered with another 4xx.
- **One mismatch.** A duplicate email in the same org is accepted (200). The worker comment said usernames are unique "like emails"; only usernames are. Behaviour is fine, since the username is the email's local part and a username clash is the only clash that exists. The comment, and the matching one in `zitadel-management.ts` ("per-org for usernames/emails"), are corrected.

## Not covered

- A tenant password policy stricter than the default (a longer minimum). The generated password is 18 characters, so a minimum up to 18 would still pass, but that was not tried.
- Only Zitadel v4.15.1; another version could answer differently.
- The tracker's sandbox row still lists #915 as open; it is updated after #1235 merges, because that PR rewrites the same table.
