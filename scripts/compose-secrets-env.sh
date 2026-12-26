#!/usr/bin/env bash
# Reads and changes the secrets a Docker Compose stack keeps in its secrets volume.
#
# Usage: scripts/compose-secrets-env.sh [option]
#   (none)                   writes the stored settings key, Redis admin password and
#                            database password into .env (SETTINGS_ENCRYPTION_KEY,
#                            REDIS_ADMIN_PASSWORD, REDIS_URL, DATABASE_URL), so processes
#                            started on the host (npm run dev:*) use the same values as
#                            the containers
#   --database-url           writes only DATABASE_URL
#   --show-database-password prints the password of the database user evtivity, for psql,
#                            pgAdmin and other tools. Changes nothing
#   --new-database-password  gives the database a new random password and restarts the
#                            services that use it. Data stays. Run it again when it was
#                            interrupted
#   --own-database-password  the same with a password you type (or pipe in)
# Only --show-database-password prints a value.
#
# Works on the project COMPOSE_PROJECT_NAME (shell or .env, default evtivity) and reads
# its <project>_secrets volume with the image of the secrets-setup service, without a
# network. Rules and tests: scripts/lib/compose-secrets.sh, scripts/docker-build.test.sh.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib/compose-secrets.sh
. "$REPO_ROOT/scripts/lib/compose-secrets.sh"

mode="${1:-all}"
case "$mode" in
  all | --database-url | --show-database-password | --new-database-password | --own-database-password) ;;
  *)
    sed -n '4,18p' "$0" | sed 's/^# \{0,1\}//' >&2
    exit 1
    ;;
esac

env_file="$REPO_ROOT/.env"
project="$(compose_project_name "$env_file")"
volume="${project}_secrets"
if ! docker volume inspect "$volume" > /dev/null 2>&1; then
  echo "No volume $volume: start the stack once with docker compose up." >&2
  exit 1
fi
image="$(awk '/^  secrets-setup:/ { s = 1; next } s && /^    image:/ { print $2; exit }' "$REPO_ROOT/docker-compose.yml")"
[ -n "$image" ] || { echo "No secrets-setup image in docker-compose.yml." >&2; exit 1; }

DATABASE_PASSWORD=''
postgres=''

read_stored() {
  docker run --rm --network none -v "$volume:/s:ro" "$image" cat "/s/store/$1" 2> /dev/null
}
run_setup() {
  local mounts=(-v "$volume:/secrets" -v "$REPO_ROOT/docker/compose-secrets:/setup:ro")
  if docker volume inspect "${project}_database-secret" > /dev/null 2>&1; then
    mounts+=(-v "${project}_database-secret:/database-secret")
  fi
  docker run --rm -i --network none "${mounts[@]}" "$image" node /setup/setup.mjs "$@"
}
containers() { # <service>
  docker ps -q --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.service=$1" --filter label=com.docker.compose.oneoff=False
}
# Over the network address of the container: its loopback and socket ask for no password.
database_opens() {
  docker exec -i "$postgres" sh -c 'IFS= read -r PGPASSWORD; export PGPASSWORD
    psql -w -h "$(hostname -i | cut -d " " -f 1)" -U evtivity -d postgres -Atqc "select 1"' > /dev/null 2>&1
}
database_sql() {
  docker exec -i "$postgres" psql -qX -v ON_ERROR_STOP=1 -U evtivity -d postgres > /dev/null 2>&1
}
# Waits up to 60 seconds for the running Postgres. Over the network address too: while
# Postgres creates a database, only its socket answers.
database_ready() {
  local tries=0
  postgres="$(containers postgres | head -n 1)"
  [ -n "$postgres" ] || return 1
  until docker exec "$postgres" sh -c 'pg_isready -q -U evtivity -h "$(hostname -i | cut -d " " -f 1)"'; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || return 1
    sleep 1
  done
}
restart_services() {
  local service id users=()
  for service in "${COMPOSE_DATABASE_SERVICES[@]}"; do
    for id in $(containers "$service"); do users+=("$id"); done
  done
  [ "${#users[@]}" -gt 0 ] || return 0
  docker restart "${users[@]}" > /dev/null
}
no_stored_password() {
  echo "No stored database password: start the stack once with this version (docker compose up -d). Nothing changed." >&2
}

# One change at a time, from every checkout that reaches this database: a Postgres
# session holds the lock and ends with this script, however that ends.
lock_database() {
  local answer='' tries=0
  lock_dir="$(mktemp -d)"
  trap 'rm -rf "$lock_dir"' EXIT
  mkfifo "$lock_dir/in"
  # A process group of its own (set -m), as in run_to_end.
  set -m
  docker exec -i "$postgres" psql -qXAt -U evtivity -d postgres < "$lock_dir/in" > "$lock_dir/out" 2> /dev/null &
  set +m
  exec 9> "$lock_dir/in"
  # Any fixed number: "EVDB".
  echo 'select pg_try_advisory_lock(1163281474);' >&9
  while [ -z "$answer" ] && [ "$tries" -lt 100 ]; do
    sleep 0.1
    answer="$(cat "$lock_dir/out")"
    tries=$((tries + 1))
  done
  [ "$answer" = t ] || {
    echo "Another change of the database password is running. Run the command again when it has ended. Nothing changed." >&2
    return 1
  }
}
# Runs a function to its end, also when Ctrl-C is pressed or the terminal goes away: a
# process group of its own gets no signal of the terminal. Its output goes to a file.
run_to_end() {
  local status=0
  trap '' INT HUP
  set -m
  "$@" < /dev/null > "$lock_dir/log" 2>&1 &
  set +m
  wait "$!" || status=$?
  trap - INT HUP
  cat "$lock_dir/log"
  return "$status"
}

settle() {
  settle_database_password read_stored run_setup database_opens restart_services
}
does_not_open() {
  echo "The stored password does not open the database: run scripts/compose-secrets-env.sh --new-database-password to give it a new one (the data stays)." >&2
}
# Sets DATABASE_PASSWORD, for .env: the one the running database accepts, stored when it
# was not. Without a running database the stored one.
current_password() {
  read_stored postgres_password > /dev/null || { no_stored_password; return 1; }
  if database_ready; then
    lock_database || return 1
    run_to_end settle || { does_not_open; return 1; }
  else
    echo "Postgres does not run: the stored database password is not checked." >&2
  fi
  DATABASE_PASSWORD="$(read_stored postgres_password)"
}
create_env_file() {
  [ -f "$env_file" ] || (umask 077 && : > "$env_file")
}

case "$mode" in
  all)
    create_env_file
    write_volume_secrets_to_env "$env_file" read_stored
    current_password
    write_database_url_to_env "$env_file" "$DATABASE_PASSWORD"
    exit 0
    ;;
  --database-url)
    create_env_file
    current_password
    write_database_url_to_env "$env_file" "$DATABASE_PASSWORD"
    exit 0
    ;;
  --show-database-password)
    # Only looks: nothing is stored or restarted.
    if database_ready; then
      find_database_password read_stored database_opens || { does_not_open; exit 1; }
    else
      DATABASE_PASSWORD="$(read_stored postgres_password)" || { no_stored_password; exit 1; }
      echo "Postgres does not run: the stored password is not checked." >&2
    fi
    printf '%s\n' "$DATABASE_PASSWORD"
    exit 0
    ;;
esac

# --new-database-password, --own-database-password
own=''
if [ "$mode" = --own-database-password ]; then
  if [ -t 0 ]; then
    read -rsp "New database password: " own && echo >&2
    read -rsp "Again: " again && echo >&2
    [ "$own" = "$again" ] || { echo "The two passwords differ. Nothing changed." >&2; exit 1; }
  else
    IFS= read -r own || true
  fi
  [ -n "$own" ] || { echo "Empty password. Nothing changed." >&2; exit 1; }
fi

read_stored postgres_password > /dev/null || { no_stored_password; exit 1; }
if [ -z "$(containers postgres)" ]; then
  (cd "$REPO_ROOT" && docker compose up -d --no-recreate postgres)
fi
database_ready || { echo "Postgres does not start: see docker compose logs postgres. Nothing changed." >&2; exit 1; }

# Whether the container has a DATABASE_URL of its own for this database: by its service or
# container name, or as its user on the published port of any host. localhost is the
# container itself, a URL for the host that load.sh ignores, except with host networking.
has_own_url() { # <container id>
  local line network='' url='' user host port published
  while IFS= read -r line; do
    [ -n "$network" ] || network="$line"
    case "$line" in DATABASE_URL=*) url="${line#*://}" ;; esac
  done << LIST
$(docker inspect "$1" --format '{{println .HostConfig.NetworkMode}}{{range .Config.Env}}{{println .}}{{end}}')
LIST
  [ -n "$url" ] || return 1
  user="${url%%:*}"
  host="${url##*@}"
  host="${host%%[/?]*}"
  port=5432
  case "$host" in *:*[0-9]) port="${host##*:}"; host="${host%:*}" ;; esac
  case "$host" in
    postgres | "$project-postgres-1") return 0 ;;
    localhost | 127.* | '[::1]' | 0.0.0.0) [ "$network" = host ] || return 1 ;;
  esac
  published="$(docker port "$postgres" 5432 | head -n 1)"
  [ "$user" = evtivity ] && [ "$port" = "${published##*:}" ]
}
# Such a service would lose the database.
for service in "${COMPOSE_DATABASE_SERVICES[@]}"; do
  for id in $(containers "$service"); do
    if has_own_url "$id"; then
      echo "The $service service has a fixed DATABASE_URL: it runs from an earlier version (update it with docker compose up -d and its --profile), or your docker-compose.override.yml sets it (change the password there by hand). Nothing changed." >&2
      exit 1
    fi
  done
done
lock_database

change() {
  settle || echo "The stored password does not open the database. Setting a new one."
  printf '%s' "$own" | change_database_password read_stored run_setup database_opens database_sql restart_services
}
echo "Changing the database password and restarting the services that use it..."
run_to_end change
echo "The database has a new password."
[ -n "$(containers api)" ] || echo "Start the stack with docker compose up -d."

# Last, and never an error: the stack does not read these values.
if [ -f "$env_file" ]; then
  if [ -n "$(env_file_value "$env_file" POSTGRES_PASSWORD)" ] && env_file_set "$env_file" POSTGRES_PASSWORD ''; then
    echo "Emptied POSTGRES_PASSWORD in .env: the stack keeps the password in its secrets volume."
  fi
  write_database_url_to_env "$env_file" "$(read_stored postgres_password)" ||
    echo "Run scripts/compose-secrets-env.sh when .env can be written: processes on the host need the new password." >&2
fi
exit 0
