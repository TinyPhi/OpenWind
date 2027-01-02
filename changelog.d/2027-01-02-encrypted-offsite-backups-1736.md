## [Unreleased — complete, encrypted backups at a second location (#1736)]

### Added

- **`scripts/backup-offsite.sh`** takes a backup, encrypts it, copies it to a second location (S3, SFTP or a mounted disk),
  removes old copies and can restore one. See "Encrypted copy at a second location" in `docs/local-setup.md`.
- **A backup now includes Zitadel's database** and, with `OPENBAO_SNAPSHOT_FILE`, the matching OpenBao snapshot. A manifest
  records what belongs together.

### Changed

- **Check your scheduled backup after upgrading.** `scripts/backup.sh` now fails when it finds no `zitadel-db` container. Set
  `ZITADEL_DB_CONTAINER` if yours has another name, or `ZITADEL_BACKUP=external` if someone else backs Zitadel up.
- A backup that fails part-way is left in a directory ending in `.partial`. Backups are readable by their owner only.
