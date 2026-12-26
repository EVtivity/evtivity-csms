#!/usr/bin/env bash
set -euo pipefail

# Local Docker build/test harness. Brings up the full stack from source via
# docker compose, optionally with a clean Postgres volume, then seeds the
# database. Needs only Docker: the seed runs in the migrate image.
# Used to smoke-test the build images locally before tagging a release.
#
# Seed strategy (after a wipe): scripts/docker-seed.sh --apply-config
# --dev-stations, which runs `npm run seed -- --apply-config` (admin + roles +
# settings with seed.config.json applied, honors SEED_DEMO from .env) then
# `npm run seed:dev` (minimal dev fixture from
# packages/database/src/seed-dev-stations.ts) for testing without the full
# demo dataset.
#
# Project name: COMPOSE_PROJECT_NAME (shell or .env), default evtivity. A
# second stack on the same machine needs its own name and free host ports
# (CSMS_PORT, PORTAL_PORT, API_PORT, OCPP_PORT, OCPI_PORT, POSTGRES_PORT,
# REDIS_PORT, OCPP_TLS_PORT, OCPP_INSPECT_PORT in .env).

unset DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH MINIKUBE_ACTIVE_DOCKERD

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# shellcheck source=lib/compose-secrets.sh
. "$REPO_ROOT/scripts/lib/compose-secrets.sh"

# Compose and this script read .env. A checkout without .env starts from the
# template.
ensure_env_file "$REPO_ROOT/.env" "$REPO_ROOT/.env.example"
set -a
# shellcheck disable=SC1091
. "$REPO_ROOT/.env"
set +a

PROJECT="$(compose_project_name "$REPO_ROOT/.env")"

# The same project name started from another checkout would be stopped and
# replaced by this build. Ask first.
REPO_ROOT_PHYSICAL="$(cd "$REPO_ROOT" && pwd -P)"
OTHER_DIRS="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
  --format '{{.Label "com.docker.compose.project.working_dir"}}' 2> /dev/null | sort -u |
  grep -vxF -e "$REPO_ROOT" -e "$REPO_ROOT_PHYSICAL" || true)"
if [ -n "$OTHER_DIRS" ]; then
  echo "Compose project '$PROJECT' already runs from another checkout: $OTHER_DIRS"
  echo "This build stops and replaces it. To run both, set COMPOSE_PROJECT_NAME and free host ports in .env."
  read -rp "Replace project '$PROJECT'? [y/N] " replace
  if [[ "$replace" != "y" && "$replace" != "Y" ]]; then
    exit 1
  fi
fi

# Collect profile flags based on user choices
PROFILES=()

echo "=== EVtivity Docker Compose Build ==="
echo ""
echo "Core services (postgres, redis, api, ocpp, csms, portal, simulator, worker) always start."
echo "Storage: simulator chaos mode (CSS_MODE=chaos) or a large network fills the database fast, mostly ocpp_message_logs and meter_values (2000 stations reached 90 GB)."
echo ""

# Network binding of the user-facing ports. Default YES: bind 0.0.0.0, so the
# stack answers on localhost and on the LAN IP (phone, tablet, another laptop
# on the same network). Pick "n" to keep it loopback-only (127.0.0.1, also the
# docker-compose.yml default when BIND_IP is unset). The answer is saved as
# BIND_IP in .env, so later `docker compose` commands bind the same way; a
# BIND_IP already in .env skips the question.
LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo "")
if [ -z "${BIND_IP:-}" ]; then
  if [ -n "$LAN_IP" ]; then
    read -rp "Allow access from other devices on your network ($LAN_IP)? [Y/n] " bind_ip
    if [[ "$bind_ip" == "n" || "$bind_ip" == "N" ]]; then
      export BIND_IP="127.0.0.1"
    else
      export BIND_IP="0.0.0.0"
    fi
  else
    export BIND_IP="127.0.0.1"
  fi
  env_file_set "$REPO_ROOT/.env" BIND_IP "$BIND_IP"
  echo "Saved BIND_IP=$BIND_IP in .env."
fi
# Portal links and the dynamic QR code URL template use PORTAL_URL (when the
# Company Portal URL setting is empty). With network access, point it at the
# LAN IP and the portal host port docker-compose.yml publishes
# (${PORTAL_PORT:-7101}), unless PORTAL_URL is already set.
lan_portal_url_default "$REPO_ROOT/.env" "$BIND_IP" "$LAN_IP" "${PORTAL_PORT:-7101}"

# Tools: pgadmin, mailpit, notify-sink (driver SMS and push), ftp, sftp and file-receiver
# (station log uploads and firmware downloads)
read -rp "Start dev tools (pgadmin, mailpit, notify-sink, ftp, sftp, file-receiver)? [y/N] " tools
if [[ "$tools" == "y" || "$tools" == "Y" ]]; then
  PROFILES+=(--profile tools)
  # Send driver SMS and push from api, ocpp and worker to notify-sink instead of
  # Twilio and Expo (off in docker-compose.yml otherwise). A value from .env wins:
  # NOTIFICATIONS_TEST_SINK_URL= (empty) keeps Twilio and Expo with the tools.
  export NOTIFICATIONS_ALLOW_TEST_SINK="${NOTIFICATIONS_ALLOW_TEST_SINK:-true}"
  export NOTIFICATIONS_TEST_SINK_URL="${NOTIFICATIONS_TEST_SINK_URL-http://notify-sink:8080}"
fi

# OCPI: ocpi server + simulators
read -rp "Start OCPI roaming (ocpi, ocpi-simulator, ocpi-cpo-sim)? [y/N] " ocpi
if [[ "$ocpi" == "y" || "$ocpi" == "Y" ]]; then
  PROFILES+=(--profile ocpi)
fi

# Monitoring: prometheus, grafana, loki, alloy
read -rp "Start monitoring (prometheus, grafana, loki, alloy)? [y/N] " monitoring
if [[ "$monitoring" == "y" || "$monitoring" == "Y" ]]; then
  PROFILES+=(--profile monitoring)
  # The worker's /metrics endpoint listens only with a port (PL-L4); Prometheus scrapes it.
  env_file_set "$REPO_ROOT/.env" WORKER_METRICS_PORT 9092
fi

# Restart postgres and redis (wipes all DB + Redis data and reseeds). Default
# no so iterating on app code does not throw away local state every rebuild.
read -rp "Restart postgres and redis (wipes DB + Redis data, reseeds)? [y/N] " restart_data
RESTART_DATA="n"
if [[ "$restart_data" == "y" || "$restart_data" == "Y" ]]; then
  RESTART_DATA="y"
fi

# docker-compose.yml has no defaults for the JWT secret and the settings key:
# write random ones into .env (scripts/lib/compose-secrets.sh). A database
# volume that stays keeps the settings key its stored credentials need, and a
# stack started without .env keeps the key generated in its secrets volume.
VOLUME_EXISTS=no
SECRETS_VOLUME_EXISTS=no
if [ "$RESTART_DATA" != "y" ]; then
  if docker volume inspect "${PROJECT}_pgdata" > /dev/null 2>&1; then VOLUME_EXISTS=yes; fi
  if docker volume inspect "${PROJECT}_secrets" > /dev/null 2>&1; then SECRETS_VOLUME_EXISTS=yes; fi
fi
ensure_compose_secrets "$REPO_ROOT/.env" "$VOLUME_EXISTS" "$SECRETS_VOLUME_EXISTS"
set -a
# shellcheck disable=SC1091
. "$REPO_ROOT/.env"
set +a

echo ""
echo "Compose project: $PROJECT"
if [ "$BIND_IP" != "127.0.0.1" ]; then
  echo "Bind IP: $BIND_IP (LAN)"
  echo "Infrastructure ports (postgres, tools, monitoring): ${INFRA_BIND_IP:-127.0.0.1}"
fi
echo "Profiles: ${PROFILES[*]:-none}"
echo "Restart data services: $RESTART_DATA"
echo ""

if [ "$RESTART_DATA" = "y" ]; then
  # Full teardown + volume removal so the next `up` starts with an empty
  # postgres + redis. --volumes avoids hard-coding the volume name -- compose
  # derives `<project>_<volume>` from the `name:` field in docker-compose.yml.
  docker compose --profile tools --profile ocpi --profile monitoring down --remove-orphans --volumes --timeout 10
else
  # Preserve postgres + redis (and their volumes). Stop only the app services
  # so they get rebuilt with the new image. The data services keep running so
  # iteration on app code does not lose local state.
  docker compose --profile tools --profile ocpi --profile monitoring stop --timeout 10 \
    api ocpp csms portal simulator worker migrate \
    ocpi ocpi-simulator ocpi-cpo-sim \
    pgadmin mailpit notify-sink ftp sftp file-receiver prometheus grafana loki alloy 2>/dev/null || true
  docker compose --profile tools --profile ocpi --profile monitoring rm -f \
    api ocpp csms portal simulator worker migrate \
    ocpi ocpi-simulator ocpi-cpo-sim \
    pgadmin mailpit notify-sink ftp sftp file-receiver prometheus grafana loki alloy 2>/dev/null || true
fi

# Wait for the OCPP TLS port to free up after the ocpp container stopped.
TLS_PORT="${OCPP_TLS_PORT:-8443}"
waited=0
while lsof -i ":$TLS_PORT" >/dev/null 2>&1; do
  if [ "$waited" -ge 30 ]; then
    echo "Port $TLS_PORT (OCPP TLS) is still in use by another process. Stop it, or set OCPP_TLS_PORT in .env." >&2
    exit 1
  fi
  sleep 1
  waited=$((waited + 1))
done

# Bring up data services first so the seed scripts can run against postgres
# while the simulator/api are still down. The simulator caches css_stations.id
# at boot, so it must start only after the seed has finished inserting the
# final css_stations rows.
# All env vars (auto-login, CSS_MODE, CSS_STATION_LIMIT, etc.) are read from
# .env via docker-compose's automatic .env loading. To enable dev auto-login,
# set VITE_CSMS_AUTO_LOGIN / VITE_PORTAL_AUTO_LOGIN in .env.
docker compose up -d postgres redis

# A preserved Redis keeps the ACL it loaded at start. Load the current
# docker/redis/acl-rules.conf, so a new key prefix or channel of this version
# reaches the service users without restarting Redis.
echo "Waiting for redis to be ready..."
# The default user is off: sign in as the dev-only admin user (docker/redis/start.sh).
# The password goes in REDISCLI_AUTH, never on the command line.
until docker compose exec -T redis sh -c 'REDISCLI_AUTH="${REDIS_ADMIN_PASSWORD:-$(cat /run/evtivity-secrets/redis_admin_password)}" redis-cli --user admin --no-auth-warning ping' 2>/dev/null | grep -q PONG; do
  sleep 1
done
docker compose exec -T redis sh /usr/local/etc/redis/start.sh --reload

# Wait for postgres to be healthy before running migrations and seeds. The
# migrate container has its own healthcheck dependency, but the host-side
# `npm run db:seed` connects directly and would race postgres startup.
echo ""
echo "Waiting for postgres to be ready..."
until docker compose exec -T postgres pg_isready -U evtivity >/dev/null 2>&1; do
  sleep 1
done

# Processes on the host (npm run dev:*, the tests) reach the database with the
# generated password: write it into DATABASE_URL of .env.
"$REPO_ROOT/scripts/compose-secrets-env.sh" --database-url || true

# Migrations are idempotent and safe to run on an existing database, so always
# apply them. Seeding only runs on a fresh DB to avoid clobbering operator
# changes.
echo "Running migrations..."
docker compose up --no-deps --build migrate

if [ "$RESTART_DATA" = "y" ]; then
  echo ""
  # The seed runs in the migrate image just built, so the host needs no Node.js.
  # The database was just wiped, so seed.config.json (and REGISTRATION_POLICY)
  # replace the migration defaults. A plain seed only adds missing settings and
  # never overwrites existing ones.
  "$REPO_ROOT/scripts/docker-seed.sh" --apply-config --dev-stations
else
  echo ""
  echo "Skipping seed (data services preserved)."
fi

# Now bring up the remaining services (api, ocpp, csms, portal, simulator,
# worker, plus any profiled services). They start with the final post-seed
# css_stations rows so the simulator's cached config.id matches what's in
# the DB.
echo ""
echo "Starting application services..."
docker compose ${PROFILES[@]+"${PROFILES[@]}"} up -d --build

# 0.0.0.0 answers on every address: print localhost, and the LAN IP for other devices.
HOST="$BIND_IP"
if [ "$BIND_IP" = "0.0.0.0" ]; then
  HOST="localhost"
fi
echo ""
echo "CSMS:     http://${HOST}:${CSMS_PORT:-7100}"
echo "Portal:   http://${HOST}:${PORTAL_PORT:-7101}"
echo "API docs: http://${HOST}:${API_PORT:-7102}/docs"
echo "OCPP:     ws://${HOST}:${OCPP_PORT:-7103}"
echo "OCPP TLS: wss://${HOST}:${TLS_PORT}"
if [[ " ${PROFILES[*]:-} " == *" ocpi "* ]]; then
  echo "OCPI:     http://${HOST}:${OCPI_PORT:-7104}"
fi
if [ "$BIND_IP" = "0.0.0.0" ] && [ -n "$LAN_IP" ]; then
  echo "From other devices on your network, use $LAN_IP in place of localhost."
fi
