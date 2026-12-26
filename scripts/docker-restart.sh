#!/usr/bin/env bash
set -euo pipefail

# Rebuild and restart one or more docker compose services without touching the
# rest of the stack. Useful for iterating on a single service after editing
# source without going through the full docker-build.sh teardown/seed cycle.
# Pass `all` to rebuild every core service.

CSMS_DIR="$(cd "$(dirname "$0")/.." && pwd)"

COMPOSE=(docker compose -f "$CSMS_DIR/docker-compose.yml")
VALID_SERVICES="migrate api ocpp worker simulator csms portal ocpi ocpi-simulator ocpi-cpo-sim"

usage() {
  echo "Usage: $0 <service> [service...]"
  echo ""
  echo "Rebuild Docker image(s) and restart the container(s) via docker compose."
  echo ""
  echo "Services: ${VALID_SERVICES}"
  echo ""
  echo "Examples:"
  echo "  $0 simulator            # Rebuild and restart the simulator (css works too)"
  echo "  $0 api ocpp             # Rebuild and restart API and OCPP"
  echo "  $0 all                  # Rebuild and restart everything"
  exit 1
}

if [ $# -eq 0 ]; then
  usage
fi

SERVICES=()
for arg in "$@"; do
  if [ "$arg" = "all" ]; then
    read -ra SERVICES <<< "$VALID_SERVICES"
    break
  fi
  # The simulator package is packages/css.
  [ "$arg" != "css" ] || arg=simulator
  if [[ " $VALID_SERVICES " != *" $arg "* ]]; then
    echo "Error: unknown service '$arg'"
    echo "Valid services: ${VALID_SERVICES}"
    exit 1
  fi
  SERVICES+=("$arg")
done

# Keep the notification test sink on when the stack runs the tools profile, as
# docker-build.sh sets it (docker-compose.yml leaves it off otherwise). A value
# in .env wins, as Compose reads it when the shell does not set the variable.
if "${COMPOSE[@]}" ps --status running --services 2> /dev/null |
  grep -qx notify-sink; then
  if ! grep -qs '^NOTIFICATIONS_ALLOW_TEST_SINK=' "${CSMS_DIR}/.env"; then
    export NOTIFICATIONS_ALLOW_TEST_SINK="${NOTIFICATIONS_ALLOW_TEST_SINK:-true}"
  fi
  if ! grep -qs '^NOTIFICATIONS_TEST_SINK_URL=' "${CSMS_DIR}/.env"; then
    export NOTIFICATIONS_TEST_SINK_URL="${NOTIFICATIONS_TEST_SINK_URL-http://notify-sink:8080}"
  fi
fi

# A running Redis keeps the ACL it loaded at start: load the current
# docker/redis/acl-rules.conf, so the restarted services get the grants of
# this version.
if "${COMPOSE[@]}" ps --status running --services 2> /dev/null |
  grep -qx redis; then
  "${COMPOSE[@]}" exec -T redis sh /usr/local/etc/redis/start.sh --reload
fi

echo "Building: ${SERVICES[*]}"
"${COMPOSE[@]}" build "${SERVICES[@]}"

# --no-deps below leaves secrets-setup out: run it first, so the services get
# the secrets of this version.
"${COMPOSE[@]}" run --rm --no-deps -T secrets-setup > /dev/null

echo ""
echo "Restarting: ${SERVICES[*]}"
"${COMPOSE[@]}" up -d --no-deps "${SERVICES[@]}"

echo ""
echo "Done."
