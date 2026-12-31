#!/usr/bin/env bash
# OpenWind setup — single command to a running system.
# Creates ../zitadel/ at runtime, pulls the official Zitadel image, generates a
# PAT, then runs the OpenWind bootstrap — all in one shot.
#
# To use a Zitadel that already runs elsewhere (for example Zitadel Cloud), set these in the
# environment or in the env file of this checkout (the environment wins). No Zitadel container is started then:
#   ZITADEL_DEPLOYMENT=external
#   ZITADEL_URL=https://<your instance>
#   ZITADEL_SETUP_PAT=<service user token>   first run only
#   BOOTSTRAP_DEMO_USERS=true                optional; external creates no demo users by default
set -euo pipefail

OW_DIR="$(cd "$(dirname "$0")" && pwd)"
ZITA_DIR="$(dirname "$OW_DIR")/zitadel"
OUTPUT_DIR="$ZITA_DIR/output"
PAT_FILE="$OUTPUT_DIR/pat.txt"
GEN_PAT_SRC="$OW_DIR/scripts/gen-pat.mjs"

# The env file is looked up by relative path below. From another directory it would look missing,
# and this script would make new secrets that do not fit the existing Zitadel volume.
cd "$OW_DIR"

# ── Colours ───────────────────────────────────────────────────────────────────
C='\033[0;36m'; G='\033[0;32m'; Y='\033[0;33m'; R='\033[0m'; DIM='\033[2m'
banner() { echo -e "\n  ${C}$1${R}"; }
ok()     { echo -e "  ${G}[+]${R} $1"; }
info()   { echo -e "  ${DIM}-->  $1${R}"; }
fail()   { echo -e "\n  ${Y}[!] $1${R}\n"; exit 1; }

# ── Which Zitadel: the local one (default) or an existing external one ────────
# Checked before anything else, so a wrong value stops with nothing created or started.

# A setting from the environment, else from .env.local; empty counts as unset.
read_setting() {
  local value="${!1:-}"
  if [[ -z "$value" && -f ".env.local" ]]; then
    value="$(sed -n "s/^$1=//p" ".env.local" | tail -n 1)"
  fi
  value="$(printf '%s' "$value" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  case "$value" in
    \"*\" | \'*\') value="${value:1:${#value}-2}" ;;
  esac
  printf '%s' "$value"
}

DEPLOYMENT_SETTING="$(read_setting ZITADEL_DEPLOYMENT)"
DEMO_USERS_SETTING="$(read_setting BOOTSTRAP_DEMO_USERS)"
ZITADEL_MODE="${DEPLOYMENT_SETTING:-local}"

case "$ZITADEL_MODE" in
  local) DEMO_USERS="${DEMO_USERS_SETTING:-true}" ;;
  external) DEMO_USERS="${DEMO_USERS_SETTING:-false}" ;;
  *) fail "ZITADEL_DEPLOYMENT must be 'local' or 'external' (empty means local)." ;;
esac
case "$DEMO_USERS" in
  true | false) ;;
  *) fail "BOOTSTRAP_DEMO_USERS must be 'true' or 'false'." ;;
esac

# Passed to the bootstrap container only when set, so a value from the environment reaches it and
# an unset one never hides the value in .env.local.
BOOTSTRAP_ENV=()
if [[ -n "$DEPLOYMENT_SETTING" ]]; then
  export ZITADEL_DEPLOYMENT="$DEPLOYMENT_SETTING"
  BOOTSTRAP_ENV+=(-e ZITADEL_DEPLOYMENT)
fi
if [[ -n "$DEMO_USERS_SETTING" ]]; then
  export BOOTSTRAP_DEMO_USERS="$DEMO_USERS_SETTING"
  BOOTSTRAP_ENV+=(-e BOOTSTRAP_DEMO_USERS)
fi

if [[ "$ZITADEL_MODE" == "external" ]]; then
  EXTERNAL_URL="$(read_setting ZITADEL_URL)"
  EXTERNAL_URL_PATTERN='^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?/?$'
  [[ -n "$EXTERNAL_URL" ]] \
    || fail "ZITADEL_DEPLOYMENT=external needs ZITADEL_URL, the https:// address of your Zitadel."
  [[ "$EXTERNAL_URL" =~ $EXTERNAL_URL_PATTERN ]] \
    || fail "ZITADEL_URL must be an https:// address with a host and no path, for example https://my-instance.zitadel.cloud"
  # Exported because docker-compose.yml builds the backend's Zitadel endpoints from it.
  export ZITADEL_URL="${EXTERNAL_URL%/}"
  BOOTSTRAP_ENV+=(-e ZITADEL_URL)

  # Handed to docker by name only, so the token is never on a command line.
  SETUP_PAT="$(read_setting ZITADEL_SETUP_PAT)"
  if [[ -n "$SETUP_PAT" ]]; then
    export ZITADEL_SETUP_PAT="$SETUP_PAT"
    BOOTSTRAP_ENV+=(-e ZITADEL_SETUP_PAT)
  elif [[ -z "$(ZITADEL_KEY_JSON='' read_setting ZITADEL_KEY_JSON)" ]]; then
    fail "The first run against an external Zitadel needs ZITADEL_SETUP_PAT, a service user's token."
  fi
  SETUP_PAT=""
fi

# ── The Zitadel address for Compose ──────────────────────────────────────────
# Compose fills ${ZITADEL_URL} in docker-compose.yml from the shell or .env, never from the env file the containers
# read. Without this, a later `docker compose up` would point the backend at the local Zitadel.
SAVED_LINE="# before external setup: "

save_compose_url() {
  local keep=""
  grep -q "^${SAVED_LINE}ZITADEL_URL=" .env 2>/dev/null && keep="1"
  [[ -f .env ]] || touch .env
  awk -v url="$ZITADEL_URL" -v saved="$SAVED_LINE" -v keep="$keep" '
    /^ZITADEL_URL=/ {
      if (!keep) { print saved $0; found = 1 }
      if (!done) { print "ZITADEL_URL=" url; done = 1 }
      next
    }
    { print }
    END {
      if (!keep && !found) print saved "ZITADEL_URL="
      if (!done) print "ZITADEL_URL=" url
    }' .env > .env.setup-tmp
  cat .env.setup-tmp > .env
  rm -f .env.setup-tmp
}

restore_compose_url() {
  grep -q "^${SAVED_LINE}ZITADEL_URL=" .env 2>/dev/null || return 0
  local external
  external="$(sed -n 's/^ZITADEL_URL=//p' .env | head -n 1 | tr -d '\r')"
  awk -v saved="$SAVED_LINE" '
    /^ZITADEL_URL=/ { next }
    index($0, saved "ZITADEL_URL=") == 1 { print substr($0, length(saved) + 1); next }
    { print }' .env > .env.setup-tmp
  cat .env.setup-tmp > .env
  rm -f .env.setup-tmp
  info "ZITADEL_URL in .env is back to its value from before the external setup"
  # Compose prefers the shell to .env, so a value left from the external setup would still win.
  if [[ -n "$external" && "${ZITADEL_URL:-}" =~ ^"$external"/?$ ]]; then
    unset ZITADEL_URL
    echo "  [!] This terminal still has ZITADEL_URL set to $external. Run: unset ZITADEL_URL"
  fi
}

# ── Compose project isolation ───────────────────────────────────────────────
# Docker volumes/networks are named "{project}_{resource}" — a GLOBAL engine
# namespace, not scoped to this checkout's path. Without a unique project name,
# a second checkout of this repo anywhere on the same machine (a test clone, a
# coworker's fork, a throwaway eval) silently shares — and can destroy — the
# real dev environment's Postgres/Zitadel data. Derive one from this checkout's
# absolute path so isolation is automatic, not something anyone has to remember.
# Respects an explicit COMPOSE_PROJECT_NAME already set in the environment
# (e.g. a server deployment pinning its own name) instead of overriding it.
PATH_HASH="$(printf '%s' "$OW_DIR" | cksum | cut -d' ' -f1)"
OW_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-openwind-${PATH_HASH}}"
ZITA_PROJECT_NAME="zitadel-${PATH_HASH}"
export COMPOSE_PROJECT_NAME="$OW_PROJECT_NAME"

# ── Deployment config — override via environment for hosted deployments ────────
# Set these in .env.server (gitignored) and source it before running this script.
# Defaults produce the standard local dev setup (localhost, HTTP).
ZITADEL_EXTERNAL_DOMAIN="${ZITADEL_EXTERNAL_DOMAIN:-localhost}"
ZITADEL_HOST_PORT="${ZITADEL_HOST_PORT:-8080}"
ZITADEL_EXTERNALSECURE="${ZITADEL_EXTERNALSECURE:-false}"
# ZITADEL_EXTERNAL_PORT is the public port browsers use (443 for HTTPS behind a
# reverse proxy, same as ZITADEL_HOST_PORT for direct HTTP deployments).
ZITADEL_EXTERNAL_PORT="${ZITADEL_EXTERNAL_PORT:-${ZITADEL_HOST_PORT}}"
# tlsMode: "disabled" for local dev (no reverse proxy), "external" when nginx/caddy
# terminates TLS in front of Zitadel. Must be "external" for EXTERNALSECURE=true to work.
ZITADEL_TLS_MODE="${ZITADEL_TLS_MODE:-disabled}"

# Browser-accessible Zitadel URL — shown in summary and used in OIDC config
if [[ "$ZITADEL_EXTERNALSECURE" == "true" ]]; then
  ZITADEL_BROWSER_URL="https://${ZITADEL_EXTERNAL_DOMAIN}"
elif [[ "$ZITADEL_EXTERNAL_DOMAIN" != "localhost" ]]; then
  ZITADEL_BROWSER_URL="http://${ZITADEL_EXTERNAL_DOMAIN}:${ZITADEL_HOST_PORT}"
else
  ZITADEL_BROWSER_URL="http://localhost:${ZITADEL_HOST_PORT}"
fi

[[ "$ZITADEL_MODE" == "external" ]] && ZITADEL_BROWSER_URL="$ZITADEL_URL"

OPENWIND_URL="${APP_URL:-http://localhost:${ADMIN_UI_HOST_PORT:-3001}}"

# ── Generated secrets (one-time, not persisted) ───────────────────────────────
# If .env.local already contains these keys (re-run scenario), reuse them.
if [[ "$ZITADEL_MODE" == "external" ]]; then
  : # No Zitadel of ours: no secrets to generate and no volume to look at.
elif [[ -f ".env.local" ]] && grep -q "^ZITADEL_MASTERKEY=" ".env.local" 2>/dev/null; then
  ZITADEL_MASTERKEY="$(grep "^ZITADEL_MASTERKEY=" ".env.local" | cut -d= -f2-)"
  ZITADEL_ADMIN_PASSWORD="$(grep "^ZITADEL_ADMIN_PASSWORD=" ".env.local" | cut -d= -f2-)"
else
  # Generate a 32-character random masterkey (exactly what Zitadel requires)
  # || true absorbs SIGPIPE: head closes the pipe after N bytes, tr exits 141,
  # and set -o pipefail would kill the script without it.
  ZITADEL_MASTERKEY="$(LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 32 || true)"
  # Generate a random admin password.  Guaranteed to meet Zitadel's default complexity
  # policy (HasUppercase, HasLowercase, HasNumber, HasSymbol):
  #   • 22 random alphanumeric chars + "@!" suffix = 24 chars total
  #   • "@!" satisfies HasSymbol; the random part provides the other classes
  #   • No $ or % so Docker Compose variable interpolation can't mangle the YAML value
  ZITADEL_ADMIN_PASSWORD="$(LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 22 || true)@!"

  # An old Zitadel volume cannot be used with new secrets: Zitadel would skip its first-time
  # setup, keep the old password, and gen-pat.mjs would fail with "Password is invalid".
  # Never remove it here. It holds every Zitadel user, and a missing .env.local does not prove
  # it is stale: docs/runbooks/openbao-secrets.md tells servers to delete that file.
  # Only this checkout's volume: another checkout has its own project name.
  ZITA_DB_VOLUME="${ZITA_PROJECT_NAME}_zitadel_db_data"
  if docker volume inspect "$ZITA_DB_VOLUME" > /dev/null 2>&1; then
    fail "The Zitadel volume $ZITA_DB_VOLUME exists, but .env.local has no ZITADEL_MASTERKEY for it.
      To keep its users, restore .env.local (on a server, from your secret store) and run setup again.
      If setup has never finished here, it has no users to keep yet.
      To start over and DELETE all its users, run:
        (cd '$ZITA_DIR' && docker compose -p $ZITA_PROJECT_NAME down)
        docker volume rm $ZITA_DB_VOLUME"
  fi
fi

echo ""
echo "  ============================================="
echo "   OpenWind Setup"
echo "  ============================================="
echo ""

if [[ ! -f ".env.local" ]]; then
  [[ -f ".env.example" ]] && cp ".env.example" ".env.local" || touch ".env.local"
fi

if [[ "$ZITADEL_MODE" == "external" ]]; then
  banner "Step 1/4  Using the existing Zitadel at $ZITADEL_URL"
  ok "No local Zitadel is created or started"

  banner "Step 2/4  Preparing the Docker network"
  # docker-compose.yml declares this network external; normally the local Zitadel creates it.
  if docker network inspect openwind_zitadel > /dev/null 2>&1; then
    info "Network openwind_zitadel already exists"
  else
    # Labelled as the local Zitadel's own network: Compose refuses one without these labels, which would
    # block a later switch back to ZITADEL_DEPLOYMENT=local.
    docker network create \
      --label com.docker.compose.network=openwind_zitadel \
      --label "com.docker.compose.project=$ZITA_PROJECT_NAME" \
      openwind_zitadel > /dev/null \
      || fail "Could not create the Docker network openwind_zitadel"
    ok "Created the Docker network openwind_zitadel"
  fi
  echo ""
else
# The local path, down to the matching `fi` before step 3, is not indented: it contains a heredoc.

# ── Step 1: Create ../zitadel/ if it doesn't exist ───────────────────────────
banner "Step 1/4  Setting up Zitadel identity provider"

if [[ ! -d "$ZITA_DIR" ]]; then
  mkdir -p "$OUTPUT_DIR"
  ok "Created $ZITA_DIR"
else
  info "Zitadel directory already exists — skipping creation"
fi

# Write docker-compose.yml for Zitadel
cat > "$ZITA_DIR/docker-compose.yml" <<COMPOSE
name: ${ZITA_PROJECT_NAME}

# Auto-generated by OpenWind setup script — do not edit manually
# Source: $GEN_PAT_SRC
# Recreate by deleting this folder and re-running ./setup.sh in the OpenWind repo.

services:

  zitadel-db:
    container_name: zitadel-db
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: zitadel
      POSTGRES_PASSWORD: zitadel_dev_password
      POSTGRES_DB: zitadel
    volumes:
      - zitadel_db_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U zitadel -d zitadel"]
      interval: 5s
      timeout: 5s
      retries: 10
      start_period: 10s
    networks:
      - internal

  zitadel:
    container_name: zitadel
    image: ghcr.io/zitadel/zitadel:v4.20.6
    restart: unless-stopped
    command: start-from-init --masterkey "${ZITADEL_MASTERKEY}" --tlsMode ${ZITADEL_TLS_MODE}
    environment:
      ZITADEL_DATABASE_POSTGRES_HOST: zitadel-db
      ZITADEL_DATABASE_POSTGRES_PORT: 5432
      ZITADEL_DATABASE_POSTGRES_DATABASE: zitadel
      ZITADEL_DATABASE_POSTGRES_USER_USERNAME: zitadel
      ZITADEL_DATABASE_POSTGRES_USER_PASSWORD: zitadel_dev_password
      ZITADEL_DATABASE_POSTGRES_USER_SSL_MODE: disable
      ZITADEL_DATABASE_POSTGRES_ADMIN_USERNAME: zitadel
      ZITADEL_DATABASE_POSTGRES_ADMIN_PASSWORD: zitadel_dev_password
      ZITADEL_DATABASE_POSTGRES_ADMIN_SSL_MODE: disable
      # Read by the `zitadel ready` health check, which otherwise expects TLS and always fails
      # (the server itself follows --tlsMode). Set true when ZITADEL_TLS_MODE is enabled.
      ZITADEL_TLS_ENABLED: "${ZITADEL_TLS_ENABLED:-false}"
      ZITADEL_EXTERNALSECURE: "${ZITADEL_EXTERNALSECURE}"
      ZITADEL_EXTERNALPORT: "${ZITADEL_EXTERNAL_PORT}"
      ZITADEL_EXTERNALDOMAIN: "${ZITADEL_EXTERNAL_DOMAIN}"
      ZITADEL_FIRSTINSTANCE_ORG_HUMAN_USERNAME: owZitadelAdmin@openwind.local
      ZITADEL_FIRSTINSTANCE_ORG_HUMAN_PASSWORD: "${ZITADEL_ADMIN_PASSWORD}"
      ZITADEL_FIRSTINSTANCE_ORG_HUMAN_PASSWORDCHANGEREQUIRED: "false"
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_FORCEMFA: "false"
      ZITADEL_DEFAULTINSTANCE_FEATURES_LOGINV2_REQUIRED: "false"
      ZITADEL_DEFAULTINSTANCE_FEATURES_TOKENEXCHANGE: "true"
    ports:
      - "${ZITADEL_HOST_PORT}:8080"
    depends_on:
      zitadel-db:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "/app/zitadel", "ready"]
      interval: 10s
      timeout: 5s
      retries: 30
      start_period: 60s
    networks:
      - internal
      - openwind_zitadel

  ow-zita-setup:
    container_name: ow-zita-setup
    profiles: [setup]
    image: node:22-alpine
    working_dir: /app
    volumes:
      - $GEN_PAT_SRC:/app/scripts/gen-pat.mjs:ro
      - $OUTPUT_DIR:/app/output
    command: node /app/scripts/gen-pat.mjs
    environment:
      ZITADEL_EXTERNALDOMAIN: "${ZITADEL_EXTERNAL_DOMAIN}"
      ZITADEL_EXTERNALSECURE: "${ZITADEL_EXTERNALSECURE}"
      ZITADEL_ADMIN_PASSWORD: "${ZITADEL_ADMIN_PASSWORD}"
    networks:
      - openwind_zitadel
    depends_on:
      zitadel:
        condition: service_started
    restart: "no"

networks:
  internal:
    internal: true
  openwind_zitadel:
    name: openwind_zitadel

volumes:
  zitadel_db_data:
COMPOSE

ok "docker-compose.yml written to $ZITA_DIR"

# ── Step 2: Start Zitadel + generate PAT ────────────────────────────────────
banner "Step 2/4  Starting Zitadel and generating bootstrap PAT"
info "(First boot takes 60-90s while Zitadel initialises)"
echo ""

# Saved before Zitadel starts, because its volume only works with these values: a run that fails
# after this point can simply be repeated.
if ! grep -q "^ZITADEL_MASTERKEY=" ".env.local" 2>/dev/null; then
  printf '\nZITADEL_MASTERKEY=%s\nZITADEL_ADMIN_PASSWORD=%s\n' \
    "$ZITADEL_MASTERKEY" "$ZITADEL_ADMIN_PASSWORD" >> ".env.local"
fi

cd "$ZITA_DIR"
# Temporarily unset COMPOSE_FILE so zitadel docker compose commands don't
# pick up the openwind compose file list (e.g. docker-compose.server.yml).
OW_COMPOSE_FILE="${COMPOSE_FILE:-}"
unset COMPOSE_FILE
# Switch to the zitadel project name — COMPOSE_PROJECT_NAME (env var) beats a
# compose file's own `name:` field, so leaving OW_PROJECT_NAME exported here
# would silently redirect Zitadel's volume onto the openwind project instead.
export COMPOSE_PROJECT_NAME="$ZITA_PROJECT_NAME"

docker compose up -d || fail "Failed to start Zitadel containers"

# Remove stale PAT file from a previous run
[[ -f "$PAT_FILE" ]] && rm -f "$PAT_FILE"

docker compose --profile setup run --rm ow-zita-setup \
  || fail "PAT generation failed — check: docker compose logs zitadel"

cd "$OW_DIR"
# Restore COMPOSE_FILE for openwind docker compose commands
[[ -n "$OW_COMPOSE_FILE" ]] && export COMPOSE_FILE="$OW_COMPOSE_FILE" || true
# Switch back to the openwind project name for all subsequent commands.
export COMPOSE_PROJECT_NAME="$OW_PROJECT_NAME"

[[ -f "$PAT_FILE" ]] || fail "PAT file not found at $PAT_FILE — gen-pat.mjs did not complete"
PAT="$(cat "$PAT_FILE" | tr -d '[:space:]')"
[[ -n "$PAT" ]] || fail "PAT file is empty"

# Remove PAT file immediately
rm -f "$PAT_FILE"
ok "PAT received (in memory — not stored on disk)"
echo ""
BOOTSTRAP_ENV=(-e "ZITADEL_SETUP_PAT=${PAT}" ${BOOTSTRAP_ENV[@]+"${BOOTSTRAP_ENV[@]}"})
fi

# ── Step 3: Run OpenWind bootstrap ──────────────────────────────────────────
banner "Step 3/4  Running OpenWind bootstrap"
if [[ "$DEMO_USERS" == "true" ]]; then
  info "(Migrations, seed data, Zitadel OIDC config, demo users)"
else
  info "(Migrations, seed data, Zitadel OIDC config)"
fi
echo ""

docker compose up -d postgres pgbouncer redis \
  || fail "Failed to start infrastructure containers"

docker compose --profile bootstrap run --build "${BOOTSTRAP_ENV[@]}" --rm bootstrap \
  || fail "Bootstrap failed — check the output above"

if [[ "$ZITADEL_MODE" == "external" ]]; then
  save_compose_url
  ok "Saved ZITADEL_URL in .env, where docker compose reads it"
else
  restore_compose_url
fi

# Clear PAT — bootstrap has converted it to key JSON in .env.local
PAT=""
BOOTSTRAP_ENV=()
unset ZITADEL_SETUP_PAT

# ── Step 4: Start app containers ─────────────────────────────────────────────
banner "Step 4/4  Starting app containers"

docker compose up -d --force-recreate ow-backend ow-frontend \
  || { echo "  [!] Could not start app containers. Run: docker compose up -d ow-backend ow-frontend"; }

ok "App containers started"

echo ""
echo "  ============================================="
echo "   Done!"
echo ""
echo "   OpenWind:  $OPENWIND_URL"
echo "   Zitadel:   $ZITADEL_BROWSER_URL"
echo "  ============================================="
echo ""
if [[ "$ZITADEL_MODE" == "local" ]]; then
  echo "   Zitadel admin (identity provider console):"
  echo "     owZitadelAdmin@openwind.local / ${ZITADEL_ADMIN_PASSWORD}"
  echo ""
fi
echo "   OpenWind app:"
if [[ "$DEMO_USERS" == "true" ]]; then
  echo "     owAdmin / OpenWind1234!   (admin)"
  echo "     owUser  / OpenWind1234!   (user)"
else
  echo "     No demo users were created. Create a user in Zitadel and grant it"
  echo "     the \"admin\" role on the OpenWind project, then sign in."
fi
echo ""
if [[ "$ZITADEL_MODE" == "external" ]]; then
  echo "   ZITADEL_URL is saved in .env, so 'docker compose ...' keeps using your Zitadel."
  echo "   Git tracks that file: do not commit this change."
  if grep -q "^ZITADEL_SETUP_PAT=." ".env.local" 2>/dev/null; then
    echo "   ZITADEL_SETUP_PAT is still in .env.local, because setup could not save a key."
    echo "   Remove it yourself: it can change everything its service user can."
  fi
  echo ""
fi
echo "   This checkout's Docker Compose project: ${OW_PROJECT_NAME}"
echo "   (isolated per checkout path — safe to run alongside other clones."
echo "    For ad-hoc 'docker compose ...' commands in a new terminal, run:"
echo "    export COMPOSE_PROJECT_NAME=${OW_PROJECT_NAME})"
echo ""
