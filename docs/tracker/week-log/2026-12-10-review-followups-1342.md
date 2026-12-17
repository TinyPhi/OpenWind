# 2026-12-10 — doc, comment and test follow-ups from the #1323–#1336 reviews (#1342)

- **Done:** Zitadel backup and restore commands and the eMudhra check (#1323 S1, S2); the tested-version note (#1323 S3); the retention-sweep revisit comment (#1324 S1); the saved-query check as a release note (#1325 S1); the runbook query for Superset accounts with no `owsub:` role (#1329 S1); the breach runbook names a role (#1330 S1); the authNexus conclusion marked inferred (#1333 S1); a test that `ROLES_CLAIM` matches in the UI and the auth package, and computed keys on `ZitadelClaims` (#1336 S1, S2).
- **Not done, and why:**
  - #1325 S2/Q1 and #1330 S2/Q3: the ADR-001 row edit is the owner's; the "counsel reviewed" checkbox on #728 is an edit to someone else's issue.
  - #1326 S1: checking shipped packs for a padded name needs the packs directory, which is not in the repository. S2 (the update schemas) is remaining drift, not a defect. S3: `@platform/teams` has no README to put the note in.
  - #1329 S2 (a dashboard's owner picker) needs a live Superset; S3 (a test that `first_name` and `last_name` come from the claims) is in Python code I did not touch.
  - #1333 S3 and #1336 S4 are conditions for when T2 is built (the roles-claim name must come only from server configuration); #1333 Q1 is the owner's ADR.
- **Check:** the backup and restore commands are the standard `pg_dump -Fc` and `pg_restore --clean --if-exists` forms; they were not rehearsed against a Zitadel database in this change.
- **Breach runbook:** I replaced the owner's name with the role. If you want the name back, it is one line in the table.
