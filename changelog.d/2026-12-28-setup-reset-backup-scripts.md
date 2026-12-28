## [Unreleased — setup, reset and backup scripts keep the right data (#ISSUE)]

### Fixed

- **The scheduled backup could miss the uploaded files.** `scripts/backup.sh` ignored `FILES_STORAGE_PATH_HOST` from `.env`, so under cron or systemd it failed or copied the default folder. It now reads the shell first and then `.env`, as Docker Compose does. **If you run backups on a schedule, check that an existing backup contains your files.**
- **`pnpm dev:reset` could wipe only one of the two databases and still say "Reset complete".** It now targets the two projects setup created for this checkout, names them before it asks, and refuses when it cannot tell that both belong to this checkout.
- **`setup.sh` failed late when `.env.local` was gone but the Zitadel volume was not.** It now stops at the start, keeps the volume and says how to restore the file or start over. It also works when it is started from another folder.
- **A second run of `pnpm setup:superset-oauth` stopped with an error when nothing had changed.** It now says the app is already up to date and prints the client id.
- **Bootstrap printed commands that do not exist.** It now names the real setup commands and the one that applies new credentials.
