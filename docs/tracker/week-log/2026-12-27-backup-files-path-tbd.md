## 2026-12-27 — the nightly backup finds the uploaded files

**Session type:** bug fix
**PR:** to be raised
**Branch:** fix/PLAT-TBD-backup-files-path
**Issue:** to be filed

`backup.sh` read `FILES_STORAGE_PATH_HOST` from the shell only. Production sets it in `.env`, which Compose reads and a
shell does not, and the documented cron line and systemd unit pass only `BACKUP_DIR`. The backup then used
`../openwind-files`: it failed if that folder was missing and copied the wrong one if it existed. The documented restore
command had the same gap.

- New `scripts/files-storage-path.sh` prints the directory: the shell first, then `.env`, then the default, as Compose
  does. It stops on a value that refers to another variable instead of guessing.
- `backup.sh` and the documented restore use it. The restore shows the directory before anything is copied.

Six tests run the new script in a temporary folder. Not run: a real backup or restore. Not covered: a deployment that
passes Compose a different file with `--env-file`; export the variable there.
