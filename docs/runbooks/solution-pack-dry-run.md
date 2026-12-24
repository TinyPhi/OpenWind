# Solution packs: reading a dry run

**Owner:** platform engineering. **Use it when:** you are about to apply a solution pack to a real tenant
(ADR-022 Amendment 2) and want to see what it will change first.

```bash
pnpm demo:apply <pack-id> --tenant <uuid> --owner <userId> --actor <sub/email> --dry-run
```

`--owner` must hold the tenant `admin` role in Zitadel. The dry run writes nothing: no config rows, no
`tenant_pack_versions` row, no audit entry.

## What the output tells you

- **Planned changes** names every schedule rule and automation rule the apply would add or update. This is
  the place to see _which_ rules change.
- **Refused** lists managed rows the tenant edited since the last apply. If anything is listed, a real apply
  would be refused and roll back, and the output says so: nothing of that version, config SQL included, would
  be written. Resolve the edits first.
- **Skipped** and **No longer in this version** list rules the tenant removed and rules this version dropped.
  Both are left as they are.
- **A rule a version drops stays managed for good.** Its hash is carried forward on every later apply, and no
  pack version can yet say "forget this rule". To back a rule out, ship a version that keeps it and switches it
  off (`enabled: false`).
- **Config SQL (run, then rolled back)** shows, per `config/*.sql` file, the rows inserted, updated and deleted
  in each table. These are **counts per table, not rows**: they show that something will change, not which
  row or which value. Use the planned changes for names, and read the file itself for values.

## What a dry run costs

A dry run runs the config SQL for real inside the apply transaction, then rolls it back. That is not free of
side effects:

- **Sequences and identity columns advance.** A rolled-back insert still uses up its ids.
- **Rows the files touch stay locked until the rollback.** A long file holds those locks for as long as it
  runs, and tenant traffic on the same rows waits.

To bound this, the dry run sets a **60-second statement timeout** and a **5-second lock timeout** for its
config SQL. A file that runs longer fails with SQLSTATE 57014, and one that would wait on a row the tenant is
using fails with 55P03, both writing nothing. For a large tenant or a heavy config file, run the dry run
off-peak, and if it times out, review the file rather than retrying at once.

Every dry run logs one `solution pack dry run` line with the tenant, pack, version, `--actor` and `--owner`. It
writes no audit row.

## If the dry run refuses: `track_counts` is off

The config SQL counts come from Postgres's per-transaction statistics (`pg_stat_xact_user_tables`). With the
server setting `track_counts` off they stay at zero however many rows a file changes, so the dry run refuses
rather than show a false "no rows changed". `track_counts` is on by default; on a managed Postgres, ask the
database operator to turn it back on (only a superuser, or a role granted `SET` on it, can change it), then run
the dry run again.

## If a config file fails

The dry run names the file and the database's own message, and writes nothing, not even `last_error`. That
message can quote a value from the tenant's data (for example `invalid input syntax for type uuid: "…"`), so
don't paste dry-run output into tickets or CI logs that people outside the tenant can read. A
guard message such as "pack config SQL changed the tenant setting or the role" means the file tried to leave
the tenant it is applied to; fix the file.
