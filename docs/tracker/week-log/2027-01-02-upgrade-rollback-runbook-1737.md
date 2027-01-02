# 2027-01-02: Upgrade and rollback runbook (#1737, part 2)

- Rehearsed on a laptop across migration 0200: upgrade, roll back on the same database, upgrade again, restore a backup. No
  records were lost except, by design, those newer than the restored backup.
- Ran the previous version's tests on the upgraded database. Only the purge and erasure coverage checks failed because of
  the upgrade: the old version does not know the new event subscription tables.
- Found that the documented `pg_restore` flags leave the application without permissions, that a new server needs the
  roles that migrations create, and that the permissions on the database itself are not in the backup.
- New rule in `.claude/rules/db-conventions.md`: the previous release must still run on the new schema.
- Still open in #1737: the first tag, `v0.1.0`, and repeating the rehearsal on the pilot server.
