# 2027-01-02: Encrypted backups at a second location (#1736, part 1)

- `scripts/backup.sh` also saves Zitadel's database, takes in the OpenBao snapshot and writes a manifest. A failed set keeps
  a `.partial` name.
- New `scripts/backup-offsite.sh`: encrypts with restic, copies to a second location, applies retention, checks and restores.
- Tried for real on throwaway services: two databases of 200,000 rows and a file, copied to S3-compatible storage and to a
  disk, then restored. All rows came back, the file was identical, and nothing was readable at the second location.
- Still open in #1736: the joint restore including Zitadel sign-in and an OpenBao test decrypt, a run on the pilot server,
  the storage provider, and the owner's confirmation of the 24 hour recovery point.
