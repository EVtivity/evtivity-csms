#!/usr/bin/env bash
# Writes the settings key and the Redis admin password that a stack started
# without .env stored in its secrets volume into .env, so processes started on
# the host (npm run dev:*) use the same values as the containers. Also points
# REDIS_URL at the admin user. Never prints a value.
#
# Reads the <project>_secrets volume (COMPOSE_PROJECT_NAME from the shell or
# .env, default evtivity) with the image of the secrets-setup service, without
# a network. Rules and tests: scripts/lib/compose-secrets.sh
# (write_volume_secrets_to_env), scripts/docker-build.test.sh.
#
# Usage: scripts/compose-secrets-env.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/compose-secrets.sh
. "$REPO_ROOT/scripts/lib/compose-secrets.sh"

env_file="$REPO_ROOT/.env"
project="$(compose_project_name "$env_file")"
volume="${project}_secrets"
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "No volume $volume: start the stack once with docker compose up." >&2
  exit 1
fi
image="$(awk '/^  secrets-setup:/ { s = 1; next } s && /^    image:/ { print $2; exit }' "$REPO_ROOT/docker-compose.yml")"
[ -n "$image" ] || { echo "No secrets-setup image in docker-compose.yml." >&2; exit 1; }

read_stored() {
  docker run --rm --network none -v "$volume:/s:ro" "$image" cat "/s/store/$1" 2> /dev/null
}

if [ ! -f "$env_file" ]; then
  (umask 077 && : > "$env_file")
fi
write_volume_secrets_to_env "$env_file" read_stored
