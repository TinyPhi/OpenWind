#!/usr/bin/env bash
# backup.sh — dumps the OpenWind and Zitadel databases and copies the uploaded files, with the matching
# OpenBao snapshot, to a timestamped local directory. scripts/backup-offsite.sh encrypts that and copies it elsewhere.
#
# Scope (see docs/local-setup.md "Backup & Disaster Recovery" for the full writeup):
#   - Postgres (tenant data, entities, workflows, automations) — critical, backed up here.
#   - Local-disk file storage (uploaded files, at FILES_STORAGE_PATH_HOST on the host —
#     see packages/files; MinIO was decommissioned in PR #340) — critical, backed up here.
#   - Zitadel's database (accounts, organisations, roles) — critical, backed up here. Its master key is NOT: a restore
#     needs the same ZITADEL_MASTERKEY, so keep that somewhere else.
#   - OpenBao — snapshots are made by whoever runs it. Point OPENBAO_SNAPSHOT_FILE at the latest one and it joins the set.
#     Without it, stored credentials in the database dump cannot be decrypted.
#   - Redis / Novu's Mongo — NOT backed up. Both are treated as rebuildable/ephemeral
#     (queues, caches, sessions, transient notification state) — see the doc for why.
#
# RPO/RTO policy: 24h RPO (nightly run via the schedule documented in
# docs/local-setup.md). RTO is the measured restore duration recorded in that doc, not a
# pre-committed number — see issue #192.
#
# Usage (ad hoc, from repo root, with the stack up via `docker compose up -d`):
#   ./scripts/backup.sh
#
# Usage (cron-able — override the output directory, everything else has dev defaults):
#   BACKUP_DIR=/var/backups/openwind ./scripts/backup.sh
#
# Env vars (all optional):
#   BACKUP_DIR           Parent directory for timestamped backup runs (default: ./backups)
#   POSTGRES_SERVICE     docker compose service name for Postgres (default: postgres)
#   POSTGRES_BACKUP_USER Postgres role used for pg_dump (default: platform)
#   POSTGRES_BACKUP_DB   Database to dump (default: platform)
#   FILES_STORAGE_PATH_HOST  Host directory holding uploaded files — same variable
#                        docker-compose.yml bind-mounts into ow-backend/ow-worker
#                        (from the shell, else `.env`, else ../openwind-files;
#                        see scripts/files-storage-path.sh)
#   ZITADEL_DB_CONTAINER Container of Zitadel's database (default: zitadel-db)
#   ZITADEL_BACKUP       Set to "external" when someone else runs and backs up your Zitadel
#   OPENBAO_SNAPSHOT_FILE  The latest OpenBao snapshot. Refused when it is empty or older than a day
#
# A set is written to <timestamp>.partial and renamed when every part succeeded. A directory that still ends in
# .partial is not a backup.

set -euo pipefail
umask 077 # the set holds personal data

cd "$(git rev-parse --show-toplevel)"

BACKUP_DIR="${BACKUP_DIR:-$(pwd)/backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FINAL_DIR="${BACKUP_DIR}/${TIMESTAMP}"
RUN_DIR="${FINAL_DIR}.partial"

POSTGRES_SERVICE="${POSTGRES_SERVICE:-postgres}"
POSTGRES_BACKUP_USER="${POSTGRES_BACKUP_USER:-platform}"
POSTGRES_BACKUP_DB="${POSTGRES_BACKUP_DB:-platform}"

ZITADEL_DB_CONTAINER="${ZITADEL_DB_CONTAINER:-zitadel-db}"
ZITADEL_BACKUP="${ZITADEL_BACKUP:-container}"
OPENBAO_SNAPSHOT_FILE="${OPENBAO_SNAPSHOT_FILE:-}"
case "$ZITADEL_BACKUP" in
  container | external) ;;
  *)
    echo "ERROR: ZITADEL_BACKUP must be \"external\" or unset, not \"${ZITADEL_BACKUP}\"." >&2
    exit 1
    ;;
esac

FILES_STORAGE_PATH_HOST="$(bash scripts/files-storage-path.sh)"

mkdir -p "$RUN_DIR"

echo "==> [1/4] Dumping Postgres database '${POSTGRES_BACKUP_DB}' (service: ${POSTGRES_SERVICE})..."
PG_DUMP_FILE="${RUN_DIR}/postgres-${POSTGRES_BACKUP_DB}.dump"
docker compose exec -T "$POSTGRES_SERVICE" \
  pg_dump -U "$POSTGRES_BACKUP_USER" -d "$POSTGRES_BACKUP_DB" --format=custom \
  > "$PG_DUMP_FILE"
echo "    -> ${PG_DUMP_FILE} ($(du -h "$PG_DUMP_FILE" | cut -f1))"

echo "==> [2/4] Copying file storage directory '${FILES_STORAGE_PATH_HOST}'..."
FILES_DIR="${RUN_DIR}/files"
if [ ! -d "$FILES_STORAGE_PATH_HOST" ]; then
  # A missing directory is ambiguous (misconfigured env var vs. a freshly
  # deployed host with no uploads yet) and dangerous to guess wrong on in a
  # backup context — silently continuing here would let a cron job report
  # success every night while producing empty file backups, with nobody
  # noticing until a real restore is needed and every backup for months
  # turns out to have zero files. Fail loudly instead; a genuinely empty
  # store is handled by pre-creating the (existing, empty) directory below.
  echo "ERROR: FILES_STORAGE_PATH_HOST=${FILES_STORAGE_PATH_HOST} does not exist." >&2
  echo "       If freshly deployed with no uploads yet, pre-create the directory:" >&2
  echo "       mkdir -p ${FILES_STORAGE_PATH_HOST}" >&2
  exit 1
fi
mkdir -p "$FILES_DIR"
cp -a "${FILES_STORAGE_PATH_HOST}/." "$FILES_DIR/"
FILE_COUNT=$(find "$FILES_DIR" -type f | wc -l | tr -d ' ')
if [ "$FILE_COUNT" -eq 0 ]; then
  echo "    INFO: 0 files backed up — expected if no attachments have been uploaded yet."
fi
echo "    -> ${FILES_DIR} (${FILE_COUNT} file(s))"

if [ "$ZITADEL_BACKUP" = external ]; then
  echo "==> [3/4] Zitadel: skipped, ZITADEL_BACKUP=external. Whoever runs it must back it up."
  ZITADEL_NOTE="external, not in this set"
else
  echo "==> [3/4] Dumping Zitadel's database (container: ${ZITADEL_DB_CONTAINER})..."
  ZITADEL_DUMP_FILE="${RUN_DIR}/zitadel.dump"
  if ! docker exec "$ZITADEL_DB_CONTAINER" pg_dump -U zitadel -d zitadel --format=custom > "$ZITADEL_DUMP_FILE"; then
    echo "ERROR: could not dump Zitadel's database. What was saved so far is in ${RUN_DIR}." >&2
    echo "       Another container name: ZITADEL_DB_CONTAINER=<name>. Zitadel run by someone else: ZITADEL_BACKUP=external" >&2
    exit 1
  fi
  echo "    -> ${ZITADEL_DUMP_FILE} ($(du -h "$ZITADEL_DUMP_FILE" | cut -f1))"
  ZITADEL_NOTE="zitadel.dump"
fi

if [ -z "$OPENBAO_SNAPSHOT_FILE" ]; then
  echo "==> [4/4] OpenBao: no snapshot given."
  echo "    WARNING: if this server keeps credentials in OpenBao, they cannot be restored from this set." >&2
  echo "             Set OPENBAO_SNAPSHOT_FILE to the latest snapshot." >&2
  OPENBAO_NOTE="none given"
else
  echo "==> [4/4] Adding the OpenBao snapshot '${OPENBAO_SNAPSHOT_FILE}'..."
  if [ ! -s "$OPENBAO_SNAPSHOT_FILE" ] || [ -z "$(find -L "$OPENBAO_SNAPSHOT_FILE" -mmin -1500)" ]; then
    echo "ERROR: ${OPENBAO_SNAPSHOT_FILE} is missing, empty or more than 25 hours old, so it may not match this database." >&2
    exit 1
  fi
  cp -L "$OPENBAO_SNAPSHOT_FILE" "${RUN_DIR}/openbao.snap"
  OPENBAO_NOTE="openbao.snap, from $(basename "$OPENBAO_SNAPSHOT_FILE")"
fi

{
  echo "taken_at=${TIMESTAMP}"
  echo "openwind_version=$(git describe --tags --match 'v[0-9]*' --always)"
  echo "openwind_commit=$(git rev-parse HEAD)"
  echo "zitadel=${ZITADEL_NOTE}"
  echo "openbao=${OPENBAO_NOTE}"
  echo "files=${FILE_COUNT}"
} > "${RUN_DIR}/manifest.txt"

mv "$RUN_DIR" "$FINAL_DIR"
echo "==> Backup complete: ${FINAL_DIR}"
