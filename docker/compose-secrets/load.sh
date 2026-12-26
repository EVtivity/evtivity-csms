#!/bin/sh
# Docker Compose entrypoint of the Node services: takes the secrets each
# service needs, then runs the service command.
#
# COMPOSE_SECRETS_DIR is the service's own grants directory of the secrets
# volume (setup.mjs writes it; Compose mounts it read-only as a volume
# subpath). Refuses to start when it shows the whole volume (`store` or
# `grants` in it): a Docker Engine before 26 ignores the subpath.
#
# COMPOSE_SECRETS lists the variables (for example "JWT_SECRET
# SETTINGS_ENCRYPTION_KEY"). A variable that is set and not empty (from .env
# or the shell) is kept; otherwise its value comes from the file of the same
# name in lower case. A SETTINGS_ENCRYPTION_KEY from the environment that
# differs from the stored key is refused: the stored credentials were
# encrypted with the stored key.
#
# COMPOSE_REDIS_USER names the service's Redis ACL user: REDIS_URL is built
# from it and COMPOSE_REDIS_PASSWORD, else the file redis_<user>_password.
#
# COMPOSE_DATABASE_HOST names the Postgres host: DATABASE_URL is built from it
# and the stored database password (database-url.mjs, which checks that the
# database opens with it). A DATABASE_URL that is set (another database, in a
# docker-compose.override.yml) is kept, except one that names localhost: it
# comes from an env_file and is for processes on the host.
#
# Fails (exit 1, names only) when a value is missing or a file is empty or
# holds anything but printable ASCII without spaces or line breaks. Warns
# (names only) when a value is a published example value. Never prints a
# value.
set -euf

dir=${COMPOSE_SECRETS_DIR:-/run/evtivity-secrets}

# Published example values (the copies of @evtivity/lib/deployment-secrets,
# checked by its unit test). The Redis ones are <user>-dev-password.
KNOWN_JWT_SECRETS='dev-secret-change-in-production dev-jwt-secret-change-in-production!!'
KNOWN_SETTINGS_KEYS='dev-encryption-key-32chars-long!'

fail() {
  echo "load.sh: $1" >&2
  exit 1
}

warn_published() {
  echo "load.sh: warning: $1 is a published example value; anyone can use it. Replace it (see .env.example)." >&2
}

# Prints the value of the file $1 (for variable $2), or fails.
read_secret() {
  file="$dir/$1"
  [ -f "$file" ] || fail "$2 is not set and $file is missing (did the secrets-setup service run?)"
  value=$(cat "$file")
  [ -n "$value" ] || fail "$file is corrupted (empty)"
  rest=$(printf '%s' "$value" | LC_ALL=C tr -d '\041-\176')
  [ -z "$rest" ] || fail "$file is corrupted (spaces or unprintable characters)"
  bytes=$(LC_ALL=C wc -c < "$file")
  [ "$((bytes))" -eq "${#value}" ] || fail "$file is corrupted (line break)"
  printf '%s' "$value"
}

if [ -e "$dir/store" ] || [ -e "$dir/grants" ]; then
  fail "$dir holds the whole secrets volume, not one service's grants: Docker Engine 26 or later is required"
fi

for name in ${COMPOSE_SECRETS:-}; do
  case "$name" in
    *[!A-Z0-9_]* | '') fail "bad name in COMPOSE_SECRETS: $name" ;;
  esac
  file=$(echo "$name" | tr '[:upper:]' '[:lower:]')
  current=$(printenv "$name" || true)
  if [ -z "$current" ]; then
    current=$(read_secret "$file" "$name")
    export "$name=$current"
  elif [ "$name" = SETTINGS_ENCRYPTION_KEY ] && [ -f "$dir/$file" ]; then
    stored=$(read_secret "$file" "$name")
    [ "$current" = "$stored" ] || fail "SETTINGS_ENCRYPTION_KEY in .env or the shell differs from the key stored in the secrets volume, which encrypted the stored credentials. Remove it from .env, or set it to the stored key."
  fi
  case "$name" in
    JWT_SECRET) known=$KNOWN_JWT_SECRETS ;;
    SETTINGS_ENCRYPTION_KEY) known=$KNOWN_SETTINGS_KEYS ;;
    *) known='' ;;
  esac
  for k in $known; do
    [ "$current" != "$k" ] || warn_published "$name"
  done
done

if [ -n "${COMPOSE_REDIS_USER:-}" ]; then
  user=$COMPOSE_REDIS_USER
  case "$user" in
    *[!a-z]*) fail "bad COMPOSE_REDIS_USER: $user" ;;
  esac
  variable="REDIS_$(echo "$user" | tr '[:lower:]' '[:upper:]')_PASSWORD"
  password=${COMPOSE_REDIS_PASSWORD:-}
  if [ -z "$password" ]; then
    password=$(read_secret "redis_${user}_password" "$variable")
  fi
  [ "$password" != "$user-dev-password" ] || warn_published "$variable"
  export REDIS_URL="redis://$user:$password@${COMPOSE_REDIS_HOST:-redis}:6379"
fi

url=${DATABASE_URL:-}
url=${url#*://}
case "${url##*@}" in
  '' | localhost | localhost[:/?]* | 127.* | '[::1]'* | 0.0.0.0*) own_url=false ;;
  *) own_url=true ;;
esac
if [ -n "${COMPOSE_DATABASE_HOST:-}" ] && [ "$own_url" = false ]; then
  # It names the problem itself, and may wait for the database: in the background,
  # so that docker stop ends it. The URL goes through memory (/dev/shm) in a file
  # only this user reads.
  database_url="$(dirname "$0")/database-url.mjs"
  export COMPOSE_SECRETS_DIR="$dir"
  out=$(mktemp /dev/shm/url.XXXXXX 2> /dev/null || mktemp 2> /dev/null || true)
  if [ -n "$out" ]; then
    node "$database_url" > "$out" &
    waiting=$!
    trap 'kill "$waiting" 2> /dev/null; rm -f "$out"; exit 143' TERM INT
    status=0
    wait "$waiting" || status=$?
    trap - TERM INT
    DATABASE_URL=$(cat "$out")
    rm -f "$out"
    [ "$status" -eq 0 ] || exit 1
  else
    # No place to write (read_only: true in an override file).
    DATABASE_URL=$(node "$database_url") || exit 1
  fi
  export DATABASE_URL
fi
unset COMPOSE_REDIS_PASSWORD url value password current stored

[ "$#" -gt 0 ] || fail "no command to run"
set +f
exec "$@"
