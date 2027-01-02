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

   All pending migrations run in one transaction, unless the release notes say otherwise. If one fails, the database is
   unchanged and the old version can start again.

6. [Check it](#check-it).

## Roll back

The previous version runs on the newer database. **Do not undo the migrations**: their "down" comments are for developers,
and dropping new tables or columns loses data.

First let the new version finish the work it has queued, because the old one may not know every kind of job. Stop new
requests, then repeat the second command until it prints nothing or only zeros twice in a row, about 15 seconds apart.
Skip this if the worker itself is what fails.

```bash
$DC stop ow-frontend ow-backend
$DC exec -T redis sh -c 'redis-cli --scan --pattern "bull:*" | grep -E ":(wait|active)$" |
  while read -r k; do echo "$k $(redis-cli llen "$k")"; done'
```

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
- Features that only the newer version has stop working until you upgrade again. Their queued jobs stay in Redis and run
  then. **Do not empty the queues in a rollback**: SLA, due-date and reminder timers live there.

To upgrade again, follow [Upgrade](#upgrade) from step 3. Migrations that already ran are skipped.

## Restore the backup

The last resort: **everything entered since the backup is lost.** The damaged database is renamed, not deleted, so the
restore can be tried again.

Use the version that the backup was made with.

**If the server is gone**, first do [Before a restore on a new server](#before-a-restore-on-a-new-server). If only the
OpenWind database is damaged, leave OpenBao and Zitadel alone and start here.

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
7. Empty the job queues, which refer to records that may no longer exist. On a new server they are already empty. Emails
   and automation runs that were waiting there are lost.

   ```bash
   $DC exec -T redis sh -c 'redis-cli --scan --pattern "bull:*" | xargs -r -n 500 redis-cli UNLINK'
   ```

   Do not use `FLUSHALL`: it also clears usage counts and rate limits. If your Redis has a password,
   `redis-cli` needs it in the variable `REDISCLI_AUTH`.

8. **Queue the timers again, also on a new server.** SLA, due-date and reminder timers exist only in Redis once they are
   queued. Without this step none of those pending at the backup ever fires, and nothing reports it. Set the time to when
   the backup was made, in UTC; it is in the name of the backup directory.

   ```bash
   $DC exec -T postgres psql -U platform -d platform -v ON_ERROR_STOP=1 \
     -v backup_time='2027-01-02 02:00:00+00' <<'SQL'
   UPDATE outbox_events o SET delivered_at = NULL
   WHERE (o.event_type = 'workflow.sla_scheduled' AND (o.payload->>'fireAt')::timestamptz > :'backup_time')
      OR (o.event_type = 'entity.due_date_scheduled' AND (o.payload->>'dueDate')::timestamptz > :'backup_time')
      OR (o.event_type = 'ticket.alert_scheduled' AND EXISTS (
            SELECT 1 FROM ticket_alerts a
            WHERE a.id = (o.payload->>'alertId')::uuid AND a.status = 'pending'
              AND a.fire_at = (o.payload->>'fireAt')::timestamptz));
   SQL
   ```

   The worker queues them when it starts. Each one checks its ticket again before it fires, so a timer that no longer
   applies does nothing. One that came due during the outage fires at once, or is dropped if that was over 48 hours ago.

9. Start with `$DC up -d --no-build` and [check it](#check-it).
10. **Repeat every user erasure and tenant purge done since the backup.** The restore brought those people back. The audit
    log in `platform_before_restore` lists them.
11. `platform_before_restore` still holds personal data, and so does `zitadel_before_restore` if you made one. Once the
    restore is signed off, have a second person confirm the names, then drop them.

### Before a restore on a new server

You need four things from the same backup: `postgres-platform.dump`, `files/`, `zitadel.dump` and the OpenBao snapshot.
You also need what is **not** in any backup, so check now that you could find each of these without the old server:

- the password of the encrypted backup copy;
- OpenBao's unseal keys;
- Zitadel's `ZITADEL_MASTERKEY` and its Compose project;
- the server's `.env` and the role files ([what to do without them](openbao-secrets.md#backup-and-restore-with-openbao)).

Keep this order. The migration step signs in to both OpenBao and Zitadel.

1. **OpenBao.** Whoever runs it starts an empty server, initialises and unseals it, then loads the snapshot:

   ```bash
   bao operator raft snapshot restore -force openbao.snap
   ```

   `-force` is needed because the new server has other keys. It is sealed again afterwards, and from then on **only the
   old server's unseal keys and root token work**. The new ones are useless. `permission denied` on the snapshot means
   that the `bao` process may not read the file.

2. **Zitadel.** Put the old Compose project back with the **same** `ZITADEL_MASTERKEY`. `setup.sh` on an empty server would
   generate a new one. Start only its database, and restore:

   ```bash
   docker stop zitadel      # only if it runs
   docker exec zitadel-db psql -U zitadel -d postgres -v ON_ERROR_STOP=1 \
     -c "ALTER DATABASE zitadel RENAME TO zitadel_before_restore" \
     -c "CREATE DATABASE zitadel"
   docker exec -i zitadel-db pg_restore -U zitadel -d zitadel --exit-on-error --single-transaction < zitadel.dump
   ```

   Then start Zitadel and **sign in to its console**. With a wrong master key Zitadel starts, and its health check passes,
   but every sign-in fails.

3. Continue with step 1 of [Restore the backup](#restore-the-backup).

## Check it

- `docker ps --format '{{.Names}} {{.Image}} {{.Status}}'`: the API, worker and web images carry the version you expect, and
  the API and worker become `healthy`.
- From the server, `curl -fsS http://127.0.0.1:3002/ready` (or your `API_HOST_PORT`) answers 200. This needs both Postgres and Redis.
- The API and worker logs show `starting` with that version, and no errors after it.
- Sign in, open an existing ticket, create one and move it a step. Its history shows the move.
- After a restore, also open an uploaded file, and run a connector that uses a stored credential if you have one.
- After a restore, compare the members in OpenWind with the users in Zitadel. The two databases are dumped minutes apart, so
  someone added or removed in between can be in only one of them. Add or remove them again.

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

### A lost server

Also on 2027-01-02, on the same laptop: one server with OpenBao, Zitadel, the API and one uploaded file, one stored
credential and one signed-in user. It was backed up to encrypted storage, switched off, and restored onto an empty one.

| Step                                              | Result                                                      | Time   |
| ------------------------------------------------- | ----------------------------------------------------------- | ------ |
| Fetch and decrypt the backup                      | All four parts present                                      | 1.0 s  |
| OpenBao: initialise, load the snapshot, unseal    | The stored credential decrypts                              | 17.5 s |
| Zitadel: restore and start                        | The same user signs in; the service account key works       | 4.2 s  |
| OpenWind database: migrate the empty one, restore | All records back                                            | 3.6 s  |
| Files and API start                               | The signed-in user opens the file; its content is identical | 1.5 s  |
| Zitadel with a wrong master key                   | Reports ready, but sign-in fails                            | -      |
| API without the OpenBao snapshot                  | Starts, but the stored credential cannot be read            | -      |
| Queues lost, timers not queued again              | No SLA, due-date or reminder timer is left                  | -      |
| Queues lost, timers queued again                  | All are back, and a due date fired once                     | -      |

These times also are a lower limit: a person looking for keys and passwords takes far longer.

**Not rehearsed:** a real server or storage provider, OpenBao as the operations team runs it (TLS, several unseal keys), the
secrets loader, PgBouncer, the web app, Superset, draining the queues of a busy server, and the `bootstrap` container
against a restored Zitadel (it set up the first server; on the second only its migration step ran).
