# 2026-12-09 — Debt batch 1, part 3: the title cache and the analytics grant test (#1311)

Two items of batch 1 of the engineering debt screen ([screen](../../reviews/engineering-debt-screen-2026-12-09.md)).

## #1297 G1, the title cache

`EntityRefValue` keeps one lookup per record id in a module-level map for the page session. The map outlived a sign-out, so on a shared device the next person could be shown a title, or a cached "no access", from the previous one. It now clears on the existing `onSessionEnd` hook (the one the notifications, on-call and user caches already use). Test: show a title, end the session, show the same id again with a lookup that now fails: the title is gone and the lookup ran again. With the clear line removed the test fails.

## #1291 G1, four blind spots in the grant-set test

The test read the role's own ACL entries, so it could not see four routes a privilege takes. Six new checks use `has_*_privilege`, which resolve `PUBLIC` and inherited grants:

1. effective `SELECT` per column equals the documented columns (covers a grant to `PUBLIC` and a grant through a role the analytics role is a member of);
2. no `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES`, `TRIGGER` on any relation or column, nothing on any sequence;
3. the role is a member of no role and is not superuser, row-security bypass, create-role, create-db or replication;
4. `USAGE` on the `public` schema only and `CREATE` on none, across every non-system schema;
5. the `SECURITY DEFINER` functions it can run are exactly `record_reporting_audit`, `reporting_bound_tenant` and `tenant_for_org` (Superset's audit write, its bound tenant and its sign-in lookup);
6. no default privilege names the role, and none reaches `PUBLIC` on tables or sequences.

**Proved by doing each thing for real** in a scratch database, one at a time: a grant to `PUBLIC`, a membership, a `SECURITY DEFINER` grant, a second schema, a default privilege. Each failed exactly the new check meant for it and no old one; the clean database passes again (12 tests).

## Left for the owner

Vijit's S1 on #1291: `workflow_events.comment` is free text users type, and it is in the granted column list, so Superset users can read it. Either say so in ADR-019's grant table or drop the column from the grant. Not changed here.
