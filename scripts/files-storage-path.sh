#!/usr/bin/env bash
# files-storage-path.sh — prints the host directory that holds uploaded files. Changes nothing.
#
# Run it from the repo root. It looks where Docker Compose looks for FILES_STORAGE_PATH_HOST: the shell first, then
# `.env`, then the default in docker-compose.yml. Cron and systemd pass no such variable, so reading only the shell
# would point the backup at a different directory from the one the containers write to.
set -euo pipefail

value="${FILES_STORAGE_PATH_HOST:-}"
# Set but empty in the shell still beats `.env`, and then means the default.
if [ -z "${FILES_STORAGE_PATH_HOST+set}" ] && [ -e .env ]; then
  value="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?FILES_STORAGE_PATH_HOST[[:space:]]*[=:][[:space:]]*//p' .env | tail -n 1 | tr -d '\r')"
  case "$value" in
    \"*\"*)
      value="${value#\"}"
      value="${value%%\"*}"
      ;;
    \'*\'*)
      value="${value#\'}"
      value="${value%%\'*}"
      ;;
    *)
      value="${value%%[[:space:]]#*}"
      value="${value%"${value##*[![:space:]]}"}"
      ;;
  esac
  case "$value" in
    *\$*)
      echo "ERROR: FILES_STORAGE_PATH_HOST in .env refers to another variable, which this script does not expand." >&2
      echo "       Write the full path in .env, or export FILES_STORAGE_PATH_HOST before running this." >&2
      exit 1
      ;;
  esac
fi

printf '%s\n' "${value:-../openwind-files}"
