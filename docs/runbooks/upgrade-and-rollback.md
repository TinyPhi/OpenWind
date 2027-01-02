# Upgrade a server, and go back

How to move a production server to a new release, go back to the previous one, and restore a backup when neither works.
**Owner:** whoever operates the server. Cutting a release and building its images is in [Releasing](releasing.md).

Rehearsed on 2027-01-02 on a laptop with throwaway data. [What was rehearsed](#what-was-rehearsed) says what was not:
**rehearse this page on your own server before it holds customer data.**

Every command runs in the checkout on the server, in a shell where these were run first. Add the other Compose files your
server uses.

```bash
source scripts/release-env.sh     # again after every `git checkout`
DC="docker compose -f docker-compose.yml -f docker-compose.prod.yml"
```

## Which one do I need?

| Situation                                                      | Do this                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A new release is out                                           | [Upgrade](#upgrade)                                                      |
| The new version misbehaves, the data is fine                   | [Roll back](#roll-back): previous images, same database. No data is lost |
| The data itself is damaged, or the server is gone              | [Restore the backup](#restore-the-backup): loses everything since it     |
| The release notes say the release cannot run with the old code | Do not roll back. Fix forward, or restore the backup                     |

## Upgrade

1. Read the release's section in `CHANGELOG.md`, including anything for operators.
2. Write down the version that runs now (`docker ps --format '{{.Names}} {{.Image}}'`), and check that its images are still
   there: `docker images | grep openwind-`. Without them, a rollback needs a rebuild.
3. Check out and build the new version. The old one keeps running.

   ```bash
   git fetch --tags origin && git checkout v0.2.0
   source scripts/release-env.sh
   $DC --profile bootstrap build
   ```

4. Stop the application, then take the backup, so that nothing is written after it. Downtime starts here.

   ```bash
   $DC stop ow-frontend ow-backend ow-worker
   ./scripts/backup.sh
   ```

   Take the matching OpenBao snapshot too: stored credentials cannot be read without it
   ([Backup and restore with OpenBao](openbao-secrets.md#backup-and-restore-with-openbao)).

5. Migrate the database, then start the new version.

   ```bash
   $DC --profile bootstrap run --rm bootstrap
   $DC up -d --no-build
   ```

   All pending migrations run in one transaction. If one fails, the database is unchanged and the old version can start
   again.

6. [Check it](#check-it).

## Roll back

The previous version runs on the newer database. **Do not undo the migrations**: their "down" comments are for developers,
and dropping new tables or columns loses data.

```bash
git checkout v0.1.0               # the previous version: the web app's source and the Compose files come from here
source scripts/release-env.sh
$DC up -d --no-build              # fails if the old images are gone, instead of building something new
```

Then [check it](#check-it).

**While rolled back:**

- **Do not purge a tenant.** The old version does not know tables added by the newer one, so it leaves their rows behind,
  and a purged tenant is skipped by every later purge.
- **Write down every user you erase.** The old version misses the newer tables here too. After upgrading again, run
  [Re-apply past user erasures](reapply-user-erasure.md).
- Features that only the newer version has stop working until you upgrade again.

To upgrade again, follow [Upgrade](#upgrade) from step 3. Migrations that already ran are skipped.

## Restore the backup

The last resort: **everything entered since the backup is lost.** The damaged database is renamed, not deleted, so the
restore can be tried again.

Use the version that the backup was made with.

1. Check out that version and run `source scripts/release-env.sh`.
2. **Only on a new server:** start Postgres, then migrate the empty database with that same version
   (`$DC --profile bootstrap run --rm bootstrap`). Some database roles are created by migrations and are not in the
   backup; without them the restore stops with `role "..." does not exist`.
3. Stop everything that uses the database, including Superset if you run it.

   ```bash
   $DC stop ow-frontend ow-backend ow-worker pgbouncer
   ```

4. Put the old database aside and restore into a new one. The rename fails if something is still connected.

   ```bash
   $DC exec -T postgres psql -U platform -d postgres -v ON_ERROR_STOP=1 \
     -c "ALTER DATABASE platform RENAME TO platform_before_restore" \
     -c "CREATE DATABASE platform"
   $DC exec -T postgres pg_restore -U platform -d platform --exit-on-error --single-transaction \
     < /var/backups/openwind/<timestamp>/postgres-platform.dump
   ```

   **Do not add `--no-owner` or `--no-privileges`.** The restore would look fine, but the API would not start and every
   query would fail with `permission denied`.

5. Give back the permissions on the database itself, which are not in the backup. Without them the application runs, but a
   later migration can fail.

   ```bash
   $DC exec -T postgres psql -U platform -d platform -v ON_ERROR_STOP=1 \
     -c "GRANT CONNECT ON DATABASE platform TO app_user, analytics_user" \
     -c "GRANT CONNECT, CREATE ON DATABASE platform TO migration_user"
   ```

6. Restore the uploaded files from the same backup ([local setup](../local-setup.md#restoring)) and, if OpenBao was lost
   too, its snapshot.
7. Empty the job queue, which refers to records that may no longer exist:

   ```bash
   $DC exec redis redis-cli FLUSHALL
   ```

8. Start with `$DC up -d --no-build` and [check it](#check-it).
9. **Repeat every user erasure and tenant purge done since the backup.** The restore brought those people back. The audit
   log in `platform_before_restore` lists them.
10. `platform_before_restore` still holds personal data. Once the restore is signed off, have a second person confirm the
    name, then drop it.

## Check it

- `docker ps --format '{{.Names}} {{.Image}} {{.Status}}'`: the API, worker and web images carry the version you expect, and
  the API and worker become `healthy`.
- From the server, `curl -fsS http://127.0.0.1:3002/ready` (or your `API_HOST_PORT`) answers 200. This needs both Postgres and Redis.
- The API and worker logs show `starting` with that version, and no errors after it.
- Sign in, open an existing ticket, create one and move it a step. Its history shows the move.

## What was rehearsed

From the commit before migration 0200 (`dcfd2eb2`) to the one after it, with the production API and worker images.

| Step                                | Result                                                                        | Downtime |
| ----------------------------------- | ----------------------------------------------------------------------------- | -------- |
| Upgrade                             | All records and history kept; new records work                                | 3.6 s    |
| Roll back, same database            | All records kept, including those made on the new version; new records work   | 1.8 s    |
| Upgrade again                       | All records kept, including those made while rolled back                      | 2.7 s    |
| Restore beside the renamed database | All records in the backup came back; the old version runs, and upgrades again | 3.1 s    |
| Restore with the flags warned about | The API does not start; every query is refused                                | -        |

The data was 60 records and a 340 KB backup, so **these times are a lower limit, not an estimate for a real server**. They
also leave out the backup itself and starting the web app.

The previous version's own tests were also run against the upgraded database. The only failures the upgrade caused were the
three checks that tenant purge and user erasure cover every table, which is where the two warnings under
[Roll back](#roll-back) come from.

**Not rehearsed:** a real server, OpenBao and the secrets loader, PgBouncer, the web app, Superset, uploaded files, the
`bootstrap` container (migrations were run from the checkout) and emptying a queue in use (the rehearsal started a new one).
