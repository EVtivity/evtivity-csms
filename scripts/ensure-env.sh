#!/usr/bin/env bash
# Prepares .env for `docker compose` (npm run dev:infra runs it first):
# creates .env from .env.example when it is missing, then writes random values
# for the secrets docker-compose.yml requires (JWT_SECRET,
# SETTINGS_ENCRYPTION_KEY, the Redis passwords) when they are missing or a
# published example value. Values already set are kept. Rules and tests:
# scripts/lib/compose-secrets.sh, scripts/docker-build.test.sh.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/compose-secrets.sh
. "$REPO_ROOT/scripts/lib/compose-secrets.sh"

ensure_env_file "$REPO_ROOT/.env" "$REPO_ROOT/.env.example"

# A database volume that exists keeps the settings key its stored credentials need.
project="$(compose_project_name "$REPO_ROOT/.env")"
volume_exists=no
if docker volume inspect "${project}_pgdata" > /dev/null 2>&1; then
  volume_exists=yes
fi
ensure_compose_secrets "$REPO_ROOT/.env" "$volume_exists"
