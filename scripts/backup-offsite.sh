#!/usr/bin/env bash
# backup-offsite.sh — takes a backup (scripts/backup.sh), encrypts it and copies it to a second location with restic.
#
#   ./scripts/backup-offsite.sh init                      once: creates the encrypted repository
#   ./scripts/backup-offsite.sh                           nightly: back up, copy, remove old copies, check
#   ./scripts/backup-offsite.sh list                      the copies at the second location
#   ./scripts/backup-offsite.sh restore <id|latest> <dir> fetches and decrypts one into a new directory
#
# Settings, from the environment:
#   OFFSITE_ENV_FILE   Required. A file with mode 0600 holding RESTIC_REPOSITORY, RESTIC_PASSWORD and the storage
#                      credentials (for S3: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY), one KEY=value per line, no quotes.
#                      Without RESTIC_PASSWORD nobody can read the copies: keep it somewhere other than this server.
#   BACKUP_DIR         As in backup.sh
#   KEEP_DAILY / KEEP_WEEKLY   Copies kept at the second location (default: 7 and 4)
#   KEEP_LOCAL_DAYS    Local sets older than this are deleted once the new one is safely copied (default: 3)
#
# restic runs in a container, so nothing is installed on the server.
set -euo pipefail
umask 077

cd "$(git rev-parse --show-toplevel)"

# restic 0.20.0. Bump deliberately, in its own commit.
RESTIC_IMAGE="restic/restic@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a"
export BACKUP_DIR="${BACKUP_DIR:-$(pwd)/backups}"
KEEP_DAILY="${KEEP_DAILY:-7}"
KEEP_WEEKLY="${KEEP_WEEKLY:-4}"
KEEP_LOCAL_DAYS="${KEEP_LOCAL_DAYS:-3}"

fail() {
  echo "ERROR: $1" >&2
  exit 1
}

for n in "$KEEP_DAILY" "$KEEP_WEEKLY" "$KEEP_LOCAL_DAYS"; do
  case "$n" in
    '' | 0 | *[!0-9]*) fail "KEEP_DAILY, KEEP_WEEKLY and KEEP_LOCAL_DAYS must be whole numbers above 0" ;;
  esac
done

ENV_FILE="${OFFSITE_ENV_FILE:-}"
[ -n "$ENV_FILE" ] || fail "set OFFSITE_ENV_FILE to the file with the repository and its password"
[ -f "$ENV_FILE" ] || fail "OFFSITE_ENV_FILE=${ENV_FILE} does not exist"
[ "$(ls -lL "$ENV_FILE" | cut -c5-10)" = "------" ] || fail "${ENV_FILE} can be read by others: chmod 600 it"
REPOSITORY="$(sed -n 's/^RESTIC_REPOSITORY=//p' "$ENV_FILE" | tail -n 1)"
[ -n "$REPOSITORY" ] || fail "${ENV_FILE} has no RESTIC_REPOSITORY"
grep -q '^RESTIC_PASSWORD=.' "$ENV_FILE" || fail "${ENV_FILE} has no RESTIC_PASSWORD"

# A path on this machine (a mounted disk or share) has to be mounted into the container as well.
MOUNTS=()
case "$REPOSITORY" in
  /*)
    [ -d "$REPOSITORY" ] || fail "${REPOSITORY} does not exist. Is the disk or share mounted?"
    MOUNTS=(-v "${REPOSITORY}:${REPOSITORY}")
    ;;
esac

# Runs restic as the calling user, which owns the backup. Arguments before `--` go to docker.
restic() {
  local docker_args=()
  while [ "$1" != "--" ]; do
    docker_args+=("$1")
    shift
  done
  shift
  docker run --rm --user "$(id -u):$(id -g)" --env-file "$ENV_FILE" \
    ${MOUNTS[@]+"${MOUNTS[@]}"} ${docker_args[@]+"${docker_args[@]}"} \
    "$RESTIC_IMAGE" --no-cache "$@"
}

case "${1:-run}" in
  init)
    restic -- init
    ;;
  list)
    restic -- snapshots
    ;;
  restore)
    [ $# -eq 3 ] || fail "usage: $0 restore <id|latest> <new directory>"
    [ ! -e "$3" ] || fail "$3 exists already: give a new directory, so that nothing is overwritten"
    mkdir -p "$3"
    TARGET="$(cd "$3" && pwd)"
    restic -v "${TARGET}:/restore" -- restore "$2" --target /restore
    echo "==> Restored to ${TARGET}/backup. Next: docs/runbooks/upgrade-and-rollback.md, \"Restore the backup\""
    ;;
  run)
    # Before taking a backup, so that a wrong password or address does not cost a full dump every night.
    echo "==> Opening the repository. If the storage does not answer, restic keeps trying for up to 15 minutes..."
    restic -- cat config > /dev/null || fail "cannot open the repository. The first time, run: $0 init"
    ./scripts/backup.sh
    SET_DIR="$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*T[0-9]*Z' | sort | tail -n 1)"
    [ -f "${SET_DIR}/manifest.txt" ] || fail "no complete backup in ${BACKUP_DIR}"
    echo "==> Copying $(basename "$SET_DIR") to the second location..."
    restic -v "${SET_DIR}:/backup:ro" -- backup /backup --host openwind --tag "$(basename "$SET_DIR")"
    echo "==> Removing copies beyond ${KEEP_DAILY} daily and ${KEEP_WEEKLY} weekly, then checking the repository..."
    restic -- forget --host openwind --group-by host --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --prune
    restic -- check
    find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d \( -name '[0-9]*T[0-9]*Z' -o -name '[0-9]*T[0-9]*Z.partial' \) \
      ! -path "$SET_DIR" -mtime "+${KEEP_LOCAL_DAYS}" -exec rm -rf {} +
    echo "==> Done: $(basename "$SET_DIR") is encrypted at the second location."
    ;;
  *)
    fail "unknown command \"$1\": use init, list, restore, or nothing"
    ;;
esac
