#!/bin/sh
# Starts Redis with one ACL user per EVtivity service (Docker Compose).
#
# Reads the users from acl-rules.conf next to this script, takes each password
# from REDIS_<USER>_PASSWORD (for example REDIS_API_PASSWORD), else from the
# generated file redis_<user>_password in the Compose secrets volume
# (COMPOSE_SECRETS_DIR, docker/compose-secrets/setup.mjs), stores it as a
# SHA-256 hash, and starts redis-server through the image's entrypoint (which
# drops to the redis user). Extra arguments are passed to redis-server. Fails
# when a password is missing or a file is empty or holds anything but
# printable ASCII without spaces or line breaks, and when the secrets
# directory shows the whole volume instead of the Redis grant (Docker Engine
# before 26). Warns (names only) on a published <user>-dev-password. No
# password goes on a command line (redis-cli reads REDISCLI_AUTH).
#
# The default user is off, so no container on the Compose network reaches
# Redis without a password. Host tooling (`npm run dev:*`, the integration
# tests, redis-cli) signs in as the dev-only `admin` user (all keys, channels
# and commands) with REDIS_ADMIN_PASSWORD. The admin user exists only here,
# never in acl-rules.conf: the Helm chart and the CDK app have none. Compose
# publishes the port on 127.0.0.1 only.
#
# `start.sh --reload` (run in the running container with docker compose exec)
# rewrites the ACL file from the current rules and loads it with ACL LOAD, so
# an upgrade applies new rules without restarting Redis. Redis keeps its
# current users when the new file does not load.
set -eu

dir=$(dirname "$0")
rules="$dir/acl-rules.conf"
acl=/tmp/users.acl
reload=false
if [ "${1:-}" = "--reload" ]; then
  reload=true
  shift
fi

secrets_dir=${COMPOSE_SECRETS_DIR:-/run/evtivity-secrets}

if [ -e "$secrets_dir/store" ] || [ -e "$secrets_dir/grants" ]; then
  echo "start.sh: $secrets_dir holds the whole secrets volume, not the Redis grant: Docker Engine 26 or later is required" >&2
  exit 1
fi

# Prints the password of variable $1: its value when set and not empty, else
# the stored file $2 when it is valid (the rule of load.sh), else nothing.
password_of() {
  value=$(printenv "$1" || true)
  if [ -z "$value" ] && [ -f "$secrets_dir/$2" ]; then
    value=$(cat "$secrets_dir/$2")
    rest=$(printf '%s' "$value" | LC_ALL=C tr -d '\041-\176')
    bytes=$(LC_ALL=C wc -c < "$secrets_dir/$2")
    if [ -n "$rest" ] || [ "$((bytes))" -ne "${#value}" ]; then value=''; fi
  fi
  printf '%s' "$value"
}

# Warns when user $1 has the published Compose password <user>-dev-password.
warn_published() {
  if [ "$2" = "$1-dev-password" ]; then
    echo "start.sh: warning: the Redis password of $1 is a published example value; anyone can use it. Replace it (see .env.example)." >&2
  fi
}

umask 077
out="$acl"
[ "$reload" = true ] && out="$acl.new"
# The file of the last start belongs to redis: where fs.protected_regular is on,
# root may not reopen it in the sticky /tmp, so a new file replaces it.
rm -f "$out"
: > "$out"
echo 'user default off' >> "$out"
admin_password=$(password_of REDIS_ADMIN_PASSWORD redis_admin_password)
if [ -z "$admin_password" ]; then
  echo "start.sh: REDIS_ADMIN_PASSWORD is not set and $secrets_dir/redis_admin_password is missing or corrupted" >&2
  exit 1
fi
warn_published admin "$admin_password"
admin_hash=$(printf '%s' "$admin_password" | sha256sum | cut -d ' ' -f 1)
echo "user admin on #$admin_hash ~* &* +@all" >> "$out"

while read -r keyword name rest; do
  case "$keyword" in
    '' | '#'*) continue ;;
    user) ;;
    *) echo "start.sh: unexpected line in $rules: $keyword $name" >&2; exit 1 ;;
  esac
  var="REDIS_$(echo "$name" | tr '[:lower:]' '[:upper:]')_PASSWORD"
  password=$(password_of "$var" "redis_${name}_password")
  if [ -z "$password" ]; then
    echo "start.sh: $var is not set and $secrets_dir/redis_${name}_password is missing or corrupted" >&2
    exit 1
  fi
  warn_published "$name" "$password"
  hash=$(printf '%s' "$password" | sha256sum | cut -d ' ' -f 1)
  echo "user $name on #$hash $rest" >> "$out"
done < "$rules"

chown redis:redis "$out"
if [ "$reload" = true ]; then
  mv "$out" "$acl"
  # A Redis started by a start.sh older than the admin user still runs with the
  # open default user and no admin: redis-cli reports the failed AUTH and runs
  # ACL LOAD as that default user, which loads the new users. Every later
  # reload signs in as admin. The last line is the ACL LOAD reply.
  result=$(REDISCLI_AUTH="$admin_password" redis-cli --user admin --no-auth-warning ACL LOAD 2>&1 | tail -n 1 || true)
  if [ "$result" != "OK" ]; then
    echo "start.sh: ACL LOAD failed: $result" >&2
    exit 1
  fi
  echo "Redis ACL reloaded from $rules"
  exit 0
fi
# Extra arguments go to redis-server (for example TLS options in tests).
exec docker-entrypoint.sh redis-server --aclfile "$acl" "$@"
