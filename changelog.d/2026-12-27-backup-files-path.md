## [Unreleased — the nightly backup finds the uploaded files]

### Fixed

- **`scripts/backup.sh` ignored `FILES_STORAGE_PATH_HOST` from `.env`.** Under cron or systemd it failed or copied the default folder instead of the uploaded files. It now reads the variable from the shell and then from `.env`, as Docker Compose does. **If you run backups on a schedule, check that an existing backup contains your files.**
