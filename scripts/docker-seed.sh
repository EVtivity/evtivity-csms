#!/usr/bin/env bash
# Seeds the Docker Compose database from the migrate image, so the host needs
# no Node.js or npm install. Runs `npm run seed` of packages/database (roles,
# settings and, with SEED_DEMO=true in .env, the demo data), then restarts a
# running simulator so it loads the seeded stations.
#
# Usage: scripts/docker-seed.sh [--apply-config] [--dev-stations]
#   --apply-config  write packages/database/seed.config.json over the existing
#                   settings (scripts/docker-build.sh, right after a wipe)
#   --dev-stations  also run seed:dev (1 dev site and 5 dev stations)
#
# The image leaves out seed.config.json (docker/backend.Dockerfile.dev.dockerignore), so it is
# mounted read-only when it exists. The test certificates of the checkout are mounted too.
set -euo pipefail

unset DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH MINIKUBE_ACTIVE_DOCKERD

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

seed_args=""
dev_stations=no
for arg in "$@"; do
  case "$arg" in
    --apply-config) seed_args=" -- --apply-config" ;;
    --dev-stations) dev_stations=yes ;;
    *)
      echo "Usage: $0 [--apply-config] [--dev-stations]" >&2
      exit 1
      ;;
  esac
done

# A SEED_DEMO from the shell wins over .env, as in Compose. A stack started
# without .env (generated secrets) needs none: the migrate service reads them.
shell_seed_demo="${SEED_DEMO:-}"
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi
SEED_DEMO="${shell_seed_demo:-${SEED_DEMO:-false}}"

run_args=(--rm -e "SEED_DEMO=${SEED_DEMO:-false}")
for name in SEED_CSS_TARGET_URL SEED_CSS_TLS_TARGET_URL; do
  if [ -n "${!name:-}" ]; then run_args+=(-e "$name=${!name}"); fi
done
if [ -f packages/database/seed.config.json ]; then
  run_args+=(-v "$REPO_ROOT/packages/database/seed.config.json:/app/packages/database/seed.config.json:ro")
fi
if [ -d packages/css/test-certs ]; then
  run_args+=(-v "$REPO_ROOT/packages/css/test-certs:/app/packages/css/test-certs:ro")
fi

command="cd packages/database && npm run seed$seed_args"
if [ "$dev_stations" = yes ]; then
  command="$command && npm run seed:dev"
fi

echo "Seeding the database (SEED_DEMO=${SEED_DEMO:-false})..."
docker compose run "${run_args[@]}" migrate sh -c "$command"

# The simulator reads its stations at start.
if [ -n "$(docker compose ps -q --status running simulator 2> /dev/null)" ]; then
  echo "Restarting the simulator to load the seeded stations..."
  docker compose restart simulator
fi
