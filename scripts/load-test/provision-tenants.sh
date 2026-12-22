#!/usr/bin/env bash
# provision-tenants.sh — creates N load-test tenants in a THROWAWAY database and prints their ids,
# one per line, for mock-issuer.mjs (which mints one token per tenant) and mixed-write.js.
#
# Why this exists: outside production every real Zitadel token is forced to DEV_TENANT_ID when that
# is set, and a real Zitadel has no cheap way to make 20 orgs, so pool-ceiling.js runs as one tenant
# (README.md). With DEV_TENANT_ID unset the API takes the tenant from the token's org claim, so a
# token per tenant id gives N real tenants and the per-tenant RLS path is exercised.
#
# This writes straight to the database. Point it ONLY at a database you will throw away (a new
# database in a scratch Postgres, never the one a developer or customer uses). There is no cleanup
# mode on purpose: drop the database.
#
# Usage:
#   LOAD_TEST_ALLOW_WRITE=yes PSQL="docker exec -i ow-test-pg psql -U platform -d load_write -v ON_ERROR_STOP=1" \
#     scripts/load-test/provision-tenants.sh 20 > tenants.txt
set -euo pipefail

count="${1:-}"
if ! [[ "$count" =~ ^[0-9]+$ ]] || [ "$count" -lt 1 ] || [ "$count" -gt 500 ]; then
  echo "usage: provision-tenants.sh <tenants 1-500>   (tenant ids go to stdout)" >&2
  exit 2
fi
if [ "${LOAD_TEST_ALLOW_WRITE:-}" != "yes" ]; then
  echo "refusing to write: set LOAD_TEST_ALLOW_WRITE=yes to confirm PSQL points at a throwaway database" >&2
  exit 2
fi
if [ -z "${PSQL:-}" ]; then
  echo "set PSQL to a command that reads SQL on stdin, e.g. \"psql postgres://.../load_write\"" >&2
  exit 2
fi

run_id="$(date +%s)"
sql=""
ids=""
for i in $(seq 1 "$count"); do
  id="$(uuidgen | tr 'A-Z' 'a-z')"
  slug="loadtest-${run_id}-${i}"
  sql+="INSERT INTO tenants (id, name, slug) VALUES ('${id}', '${slug}', '${slug}');
"
  ids+="${id}"$'\n'
done

printf '%s' "$sql" | $PSQL -q >/dev/null
printf '%s' "$ids"
