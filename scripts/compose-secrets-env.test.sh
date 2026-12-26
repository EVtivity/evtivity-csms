#!/usr/bin/env bash
# Runs scripts/compose-secrets-env.sh itself against a stand-in for docker: a program that
# keeps the secrets volume, the password of the database and the restarts in a folder, and can
# end the script the hard way at a given step. setup.mjs is the real one.
# Needs Node. Usage: bash scripts/compose-secrets-env.test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
unset COMPOSE_PROJECT_NAME POSTGRES_PASSWORD

failures=0
passes=0
check() {
  if [ "$2" = "$3" ]; then
    passes=$((passes + 1))
  else
    failures=$((failures + 1))
    echo "FAIL: $1: expected '$2', got '$3'"
  fi
}

# A checkout of its own: the script writes .env beside itself.
repo="$work/repo"
mkdir -p "$repo/scripts/lib" "$repo/docker" "$work/bin"
cp "$ROOT/scripts/compose-secrets-env.sh" "$repo/scripts/"
cp "$ROOT/scripts/lib/compose-secrets.sh" "$repo/scripts/lib/"
cp -R "$ROOT/docker/compose-secrets" "$repo/docker/"
cp "$ROOT/docker-compose.yml" "$repo/"

cat > "$work/bin/docker" << 'EOF'
#!/usr/bin/env bash
# FAKE: the state folder. FAKE_KILL: the step at which the script dies (kill -9).
all="$*"
die_at() {
  [ "${FAKE_KILL:-}" = "$1" ] || return 0
  kill -9 "$(cat "$FAKE/main")" 2> /dev/null
  kill -9 -- "-$(ps -o pgid= -p $$ | tr -d ' ')"
}
case "$1" in
  volume) [ -d "$FAKE/vol" ] ;;
  ps)
    service="${all##*com.docker.compose.service=}"
    service="${service%% *}"
    if grep -qx "$service" "$FAKE/running"; then echo "$service-id"; fi
    ;;
  inspect)
    cat "$FAKE/network-$2" 2> /dev/null || echo evtivity_default
    cat "$FAKE/env-$2" 2> /dev/null || echo NODE_ENV=development
    ;;
  port) echo 127.0.0.1:15433 ;;
  run)
    case "$all" in
      *" cat /s/store/"*) cat "$FAKE/vol/store/${all##*/s/store/}" ;;
      *"/setup/setup.mjs "*)
        action="${all##* }"
        die_at "$action"
        # shellcheck disable=SC2086
        SECRETS_DIR="$FAKE/vol" DATABASE_SECRET_DIR="$FAKE/dbs" node "$FAKE_SETUP" database-password "$action"
        ;;
    esac
    ;;
  exec)
    case "$all" in
      *pg_isready*) exit 0 ;;
      *"hostname -i"*)
        IFS= read -r password
        [ "$password" = "$(cat "$FAKE/db")" ]
        ;;
      *"psql -qXAt"*)
        IFS= read -r _
        if mkdir "$FAKE/lock" 2> /dev/null; then
          echo t
          cat > /dev/null
          rmdir "$FAKE/lock"
        else
          echo f
        fi
        ;;
      *"psql -qX "*)
        cat > "$FAKE/sql"
        sed -n "s/^ALTER ROLE evtivity PASSWORD '\(.*\)';$/\1/p" "$FAKE/sql" | tr -d '\n' > "$FAKE/db"
        die_at sql
        ;;
    esac
    ;;
  restart)
    shift
    sleep "${FAKE_RESTART_SECONDS:-0}"
    echo "$*" >> "$FAKE/restarts"
    cp "$FAKE_ENV" "$FAKE/env-at-restart" 2> /dev/null || true
    die_at restart
    ;;
esac
EOF
chmod +x "$work/bin/docker"
export FAKE="$work/state" FAKE_SETUP="$ROOT/docker/compose-secrets/setup.mjs" FAKE_ENV="$repo/.env"
export PATH="$work/bin:$PATH"

stack() { # <stored> <database>
  rm -rf "$FAKE"
  mkdir -p "$FAKE/vol/store" "$FAKE/dbs"
  printf '%s' minio-password > "$FAKE/vol/store/minio_root_password"
  printf '%s' settings-key > "$FAKE/vol/store/settings_encryption_key"
  printf '%s' redis-password > "$FAKE/vol/store/redis_admin_password"
  printf '%s' "$1" | SECRETS_DIR="$FAKE/vol" DATABASE_SECRET_DIR="$FAKE/dbs" node "$FAKE_SETUP" database-password store
  printf '%s' "$2" > "$FAKE/db"
  printf '%s\n' postgres api worker > "$FAKE/running"
  : > "$FAKE/restarts"
  printf '%s\n' "DATABASE_URL=postgres://evtivity:$1@localhost:5433/evtivity" > "$repo/.env"
}
run() { # <option>: sets status and out
  status=0
  bash -c 'echo $$ > "$FAKE/main"; exec bash "$@"' x "$repo/scripts/compose-secrets-env.sh" "$@" > "$work/out" 2>&1 < "${input:-/dev/null}" || status=$?
  out="$(cat "$work/out")"
}
stored() { cat "$FAKE/vol/store/postgres_password"; }
url() { sed -n 's/^DATABASE_URL=//p' "$repo/.env"; }
settled() { # one password everywhere, nothing left over
  [ "$(stored)" = "$(cat "$FAKE/db")" ] && [ "$(cat "$FAKE/dbs/postgres_password")" = "$(stored)" ] &&
    [ ! -e "$FAKE/vol/store/postgres_password_next" ] && [ ! -e "$FAKE/vol/grants/api/postgres_password_next" ] &&
    [ "$(cat "$FAKE/vol/grants/api/postgres_password")" = "$(stored)" ] && echo yes || echo no
}
granted() { # the services can find the password of the database
  if cat "$FAKE"/vol/grants/api/postgres_password* 2> /dev/null | tr -d '\n' | grep -qF "$(cat "$FAKE/db")"; then echo yes; else echo no; fi
}

# --- The change ---
stack evtivity evtivity
echo 'POSTGRES_PASSWORD="old one"' >> "$repo/.env"
run --new-database-password
check "change: exit" 0 "$status"
check "change: a random password" yes "$([[ "$(cat "$FAKE/db")" =~ ^[0-9a-f]{64}$ ]] && echo yes || echo no)"
check "change: stored, granted, copied for Postgres" yes "$(settled)"
check "change: restarts the running services once, never Postgres" "api-id worker-id" "$(cat "$FAKE/restarts")"
check "change: .env is written after the restart" postgres://evtivity:evtivity@localhost:5433/evtivity "$(sed -n 's/^DATABASE_URL=//p' "$FAKE/env-at-restart")"
check "change: .env has the new password" "postgres://evtivity:$(stored)@localhost:5433/evtivity" "$(url)"
check "change: POSTGRES_PASSWORD emptied" "POSTGRES_PASSWORD=" "$(grep POSTGRES_PASSWORD "$repo/.env")"
check "change: prints no password" no "$([[ "$out" == *"$(stored)"* ]] && echo yes || echo no)"
check "change: Postgres logs nothing of it" "SET log_statement = 'none'; SET log_min_duration_statement = -1; SET log_min_error_statement = 'panic';" "$(head -n 1 "$FAKE/sql")"
check "change: the lock is free again" no "$(sleep 0.3; [ -e "$FAKE/lock" ] && echo yes || echo no)"

printf '%s\n' own-password > "$work/own"
input="$work/own"
run --own-database-password
unset input
check "own password" "0 own-password yes" "$status $(cat "$FAKE/db") $(settled)"

# --- A .env that cannot be written costs nothing but the message ---
stack evtivity evtivity
chmod 500 "$repo"
run --new-database-password
chmod 700 "$repo"
if [ "$(id -u)" != 0 ]; then
  check ".env not writable: the change is done" "0 yes api-id worker-id" "$status $(settled) $(cat "$FAKE/restarts")"
  check ".env not writable: said" yes "$([[ "$out" == *"when .env can be written"* ]] && echo yes || echo no)"
fi

# --- Killed at each step: the services find the password, the next run finishes ---
for step in begin sql restart store; do
  for next in --new-database-password --database-url; do
    stack old-one old-one
    FAKE_KILL="$step" run --new-database-password 2> /dev/null
    check "killed at $step: ended" yes "$([ "$status" -ne 0 ] && echo yes || echo no)"
    if [ "$step" != begin ]; then check "killed at $step: the services find the password" yes "$(granted)"; fi
    sleep 0.3
    : > "$FAKE/restarts"
    before="$(cat "$FAKE/db")"
    run "$next"
    check "killed at $step, then $next: settled" "0 yes" "$status $(settled)"
    check "killed at $step, then $next: .env" "postgres://evtivity:$(cat "$FAKE/db")@localhost:5433/evtivity" "$(url)"
    if [ "$step" != begin ]; then
      check "killed at $step, then $next: the services restart" yes "$([ -s "$FAKE/restarts" ] && echo yes || echo no)"
    fi
    if [ "$next" = --database-url ]; then check "killed at $step, then $next: no new password" "$before" "$(cat "$FAKE/db")"; fi
  done
done

# --- A lost terminal does not stop a change that began ---
stack evtivity evtivity
FAKE_RESTART_SECONDS=2 run --new-database-password &
pid=$!
sleep 1.2
kill -HUP "$(cat "$FAKE/main")"
wait "$pid" || true
sleep 1.5
check "lost terminal: the change ends" yes "$(settled)"
check "lost terminal: .env follows" "postgres://evtivity:$(cat "$FAKE/db")@localhost:5433/evtivity" "$(url)"

# --- Two at once: the second one changes nothing ---
stack evtivity evtivity
FAKE_RESTART_SECONDS=2 run --new-database-password &
pid=$!
sleep 1.2
for option in --new-database-password --database-url; do
  status=0
  second="$(bash "$repo/scripts/compose-secrets-env.sh" "$option" 2>&1 < /dev/null)" || status=$?
  check "$option beside a change: refused" "1 yes" "$status $([[ "$second" == *"Another change"* ]] && echo yes || echo no)"
done
wait "$pid"
check "two at once: one password" yes "$(settled)"

# --- Refused before anything changes ---
stack evtivity evtivity
echo 'DATABASE_URL=postgres://evtivity:evtivity@postgres:5432/evtivity' > "$FAKE/env-worker-id"
run --new-database-password
check "a service with a fixed DATABASE_URL: refused" "1 evtivity yes" "$status $(cat "$FAKE/db") $([[ "$out" == *"The worker service"* ]] && echo yes || echo no)"
for own in evtivity:x@host.docker.internal:15433/evtivity evtivity:x@192.168.1.20:15433/evtivity?sslmode=disable \
  evtivity:x@evtivity-postgres-1/evtivity; do
  echo "DATABASE_URL=postgres://$own" > "$FAKE/env-worker-id"
  run --new-database-password
  check "a service with $own: refused" "1 evtivity" "$status $(cat "$FAKE/db")"
done
echo 'DATABASE_URL=postgres://evtivity:x@localhost:15433/evtivity' > "$FAKE/env-worker-id"
echo host > "$FAKE/network-worker-id"
run --new-database-password
check "a localhost URL with host networking: refused" "1 evtivity" "$status $(cat "$FAKE/db")"
rm "$FAKE/network-worker-id"
for own in evtivity:x@db.example.com:5432/evtivity other:x@db.example.com:15433/x; do
  echo "DATABASE_URL=postgres://$own" > "$FAKE/env-worker-id"
  run --new-database-password
  check "a service with another database ($own): changed" "0 yes" "$status $(settled)"
done
# The URL for the host that an env_file brings along is not one.
echo 'DATABASE_URL=postgres://evtivity:evtivity@localhost:15433/evtivity' > "$FAKE/env-worker-id"
run --new-database-password
check "a service with the localhost URL of .env: changed" "0 yes" "$status $(settled)"

# --- Repair and show ---
stack made-up evtivity
run --show-database-password
check "show: the password that opens the database" "0 evtivity" "$status $out"
check "show: changes nothing" "made-up " "$(stored) $(cat "$FAKE/restarts")"
run
check "no option: stores the right one and restarts the services" "0 yes api-id worker-id" "$status $(settled) $(cat "$FAKE/restarts")"
: > "$FAKE/restarts"
run
check "no option again: no restart" "0 " "$status $(cat "$FAKE/restarts")"
stack made-up lost
run --show-database-password
check "show: none opens" "1 yes" "$status $([[ "$out" == *--new-database-password* ]] && echo yes || echo no)"
run --database-url
check "none opens: .env stays" "1 postgres://evtivity:made-up@localhost:5433/evtivity" "$status $(url)"
run --new-database-password
check "none opens: a change helps" "0 yes" "$status $(settled)"

echo "compose-secrets-env: $passes passed, $failures failed"
[ "$failures" -eq 0 ]
