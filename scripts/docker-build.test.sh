#!/usr/bin/env bash
# Tests for scripts/lib/compose-secrets.sh, the secrets and portal URL steps of scripts/docker-build.sh.
# Runs in a throwaway directory. Usage: bash scripts/docker-build.test.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/compose-secrets.sh
source "$SCRIPT_DIR/lib/compose-secrets.sh"

failures=0
passes=0
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

check() {
  local name="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    passes=$((passes + 1))
  else
    failures=$((failures + 1))
    echo "FAIL: $name: expected '$expected', got '$actual'"
  fi
}

is_random() {
  if [[ "$1" =~ ^[0-9a-f]{64}$ ]]; then echo yes; else echo no; fi
}

# A new stack without an env file gets random values for every secret.
env="$work/new.env"
ensure_compose_secrets "$env" no > /dev/null 2>&1
check "new JWT_SECRET" yes "$(is_random "$(env_file_value "$env" JWT_SECRET)")"
check "new SETTINGS_ENCRYPTION_KEY" yes "$(is_random "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)")"
check "new REDIS_ADMIN_PASSWORD" yes "$(is_random "$(env_file_value "$env" REDIS_ADMIN_PASSWORD)")"
check "new REDIS_URL uses the admin user" \
  "redis://admin:$(env_file_value "$env" REDIS_ADMIN_PASSWORD)@localhost:6379" \
  "$(env_file_value "$env" REDIS_URL)"
first="$(env_file_value "$env" JWT_SECRET)"
ensure_compose_secrets "$env" no > /dev/null 2>&1
check "a second run keeps the generated JWT_SECRET" "$first" "$(env_file_value "$env" JWT_SECRET)"
check "one JWT_SECRET line" 1 "$(grep -c '^JWT_SECRET=' "$env")"

# A moved Redis host port (REDIS_PORT) goes into the new REDIS_URL, also when
# the default example URL of .env.example is rewritten.
env="$work/redis-port.env"
printf '%s\n' 'REDIS_PORT=16379' 'REDIS_URL=redis://admin:admin-dev-password@localhost:6379' > "$env"
ensure_compose_secrets "$env" no > /dev/null 2>&1
check "REDIS_URL uses REDIS_PORT" \
  "redis://admin:$(env_file_value "$env" REDIS_ADMIN_PASSWORD)@localhost:16379" \
  "$(env_file_value "$env" REDIS_URL)"

# The published example values of .env.example are replaced on a new stack.
env="$work/example.env"
printf '%s\n' 'API_PORT=7102' 'JWT_SECRET=dev-jwt-secret-change-in-production!!' \
  'SETTINGS_ENCRYPTION_KEY=dev-encryption-key-32chars-long!' 'REDIS_URL=redis://localhost:6379' \
  > "$env"
ensure_compose_secrets "$env" no > /dev/null 2>&1
check "example JWT_SECRET replaced" yes "$(is_random "$(env_file_value "$env" JWT_SECRET)")"
check "example key replaced" yes "$(is_random "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)")"
check "other lines kept" 7102 "$(env_file_value "$env" API_PORT)"

# An existing database volume keeps (or gets) the earlier built-in settings key, with a warning.
env="$work/existing.env"
printf '%s\n' 'JWT_SECRET=dev-jwt-secret-change-in-production!!' > "$env"
warning="$(ensure_compose_secrets "$env" yes 2>&1 > /dev/null)"
check "existing volume gets the built-in key" 'dev-encryption-key-32chars-long!' \
  "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)"
warned=no
[[ "$warning" == *Warning:* ]] && warned=yes
check "existing volume warns" yes "$warned"
check "existing volume still gets a new JWT_SECRET" yes "$(is_random "$(env_file_value "$env" JWT_SECRET)")"

# Every service Redis password is generated, and the published defaults are replaced.
env="$work/redis.env"
printf '%s\n' 'REDIS_API_PASSWORD=api-dev-password' 'REDIS_CSS_PASSWORD=own-css-password' > "$env"
ensure_compose_secrets "$env" no > /dev/null 2>&1
for name in REDIS_API_PASSWORD REDIS_OCPP_PASSWORD REDIS_OCPI_PASSWORD REDIS_WORKER_PASSWORD; do
  check "generates the service Redis password $name" yes "$(is_random "$(env_file_value "$env" "$name")")"
done
check "keeps an own service Redis password" own-css-password "$(env_file_value "$env" REDIS_CSS_PASSWORD)"
api_pw="$(env_file_value "$env" REDIS_API_PASSWORD)"
ensure_compose_secrets "$env" no > /dev/null 2>&1
check "a second run keeps the service Redis password" "$api_pw" "$(env_file_value "$env" REDIS_API_PASSWORD)"

# An existing volume with an own key keeps it, silently.
env="$work/own.env"
own="$(openssl rand -hex 32)"
printf '%s\n' "SETTINGS_ENCRYPTION_KEY=$own" > "$env"
warning="$(ensure_compose_secrets "$env" yes 2>&1 > /dev/null)"
check "own key kept" "$own" "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)"
check "own key no warning" "" "$warning"

# The project name comes from the shell, then the env file, then the evtivity default.
env="$work/project.env"
printf '%s\n' 'API_PORT=7102' > "$env"
check "default project name" evtivity "$(unset COMPOSE_PROJECT_NAME; compose_project_name "$env")"
check "no env file uses the default" evtivity "$(unset COMPOSE_PROJECT_NAME; compose_project_name "$work/missing.env")"
printf '%s\n' 'COMPOSE_PROJECT_NAME=second' >> "$env"
check "project name from the env file" second "$(unset COMPOSE_PROJECT_NAME; compose_project_name "$env")"
check "project name from the shell wins" third "$(COMPOSE_PROJECT_NAME=third compose_project_name "$env")"

# ensure_env_file copies the example only when the env file is missing.
example="$work/example.template"
printf '%s\n' 'JWT_SECRET=' 'SETTINGS_ENCRYPTION_KEY=' > "$example"
env="$work/fresh.env"
ensure_env_file "$env" "$example" > /dev/null
check "env file created from the example" "$(cat "$example")" "$(cat "$env")"
printf '%s\n' 'KEEP=1' > "$env"
ensure_env_file "$env" "$example" > /dev/null
check "existing env file kept" 'KEEP=1' "$(cat "$env")"

# The fresh setup path (scripts/ensure-env.sh): an example with empty secrets
# gets random values, so `docker compose` interpolation succeeds.
env="$work/from-example.env"
cp "$SCRIPT_DIR/../.env.example" "$env"
ensure_compose_secrets "$env" no > /dev/null 2>&1
check "example JWT_SECRET filled" yes "$(is_random "$(env_file_value "$env" JWT_SECRET)")"
check "example SETTINGS_ENCRYPTION_KEY filled" yes \
  "$(is_random "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)")"
check "the committed example holds no settings key" "" \
  "$(env_file_value "$SCRIPT_DIR/../.env.example" SETTINGS_ENCRYPTION_KEY)"

# A stack started without .env (generated secrets volume): no settings key is
# written, with or without a database volume, so the generated key stays in use.
for db in no yes; do
  env="$work/secrets-volume-$db.env"
  : > "$env"
  ensure_compose_secrets "$env" "$db" yes > /dev/null 2>&1
  check "secrets volume, database $db: no settings key written" "" \
    "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)"
  check "secrets volume, database $db: JWT_SECRET still written" yes \
    "$(is_random "$(env_file_value "$env" JWT_SECRET)")"
done
# A settings key already in .env is kept beside a secrets volume.
env="$work/secrets-volume-own.env"
printf '%s\n' 'SETTINGS_ENCRYPTION_KEY=own-settings-key-0123456789abcdef0123' > "$env"
ensure_compose_secrets "$env" yes yes > /dev/null 2>&1
check "secrets volume: own settings key kept" own-settings-key-0123456789abcdef0123 \
  "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)"
# The built-in key beside a secrets volume (and no database) is kept, not replaced:
# the volume stores it and the services would refuse a new one.
env="$work/secrets-volume-builtin.env"
printf '%s\n' 'SETTINGS_ENCRYPTION_KEY=dev-encryption-key-32chars-long!' > "$env"
ensure_compose_secrets "$env" no yes > /dev/null 2>&1
check "secrets volume: built-in key kept" 'dev-encryption-key-32chars-long!' \
  "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)"

# write_volume_secrets_to_env (scripts/compose-secrets-env.sh): the stored values reach
# the env file, never the output.
store="$work/store"
mkdir -p "$store"
printf '%s' 'stored-settings-key-0123456789abcdef0123' > "$store/settings_encryption_key"
printf '%s' 'stored-admin-password-0123456789abcdef' > "$store/redis_admin_password"
read_store() { [ -f "$store/$1" ] && cat "$store/$1"; }
env="$work/host.env"
printf '%s\n' 'REDIS_PORT=16379' > "$env"
out="$(write_volume_secrets_to_env "$env" read_store 2>&1)"
check "host env gets the stored settings key" stored-settings-key-0123456789abcdef0123 \
  "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)"
check "host env gets the stored admin password" stored-admin-password-0123456789abcdef \
  "$(env_file_value "$env" REDIS_ADMIN_PASSWORD)"
check "host REDIS_URL uses the admin user and REDIS_PORT" \
  "redis://admin:stored-admin-password-0123456789abcdef@localhost:16379" "$(env_file_value "$env" REDIS_URL)"
check "host env output holds no value" no "$([[ "$out" == *stored-* ]] && echo yes || echo no)"
env="$work/host-other-key.env"
printf '%s\n' 'SETTINGS_ENCRYPTION_KEY=another-key-0123456789abcdef01234567' > "$env"
set +e
write_volume_secrets_to_env "$env" read_store > /dev/null 2>&1
status=$?
set -e
check "host env with another settings key refused" 1 "$status"
check "host env with another settings key unchanged" another-key-0123456789abcdef01234567 \
  "$(env_file_value "$env" SETTINGS_ENCRYPTION_KEY)"
check "host env with another settings key gets no admin password" "" \
  "$(env_file_value "$env" REDIS_ADMIN_PASSWORD)"
env="$work/host-own-admin.env"
printf '%s\n' 'REDIS_ADMIN_PASSWORD=own-admin' > "$env"
write_volume_secrets_to_env "$env" read_store > /dev/null 2>&1
check "host env keeps its own admin password" own-admin "$(env_file_value "$env" REDIS_ADMIN_PASSWORD)"

# The env file holds the generated secrets: owner read and write only (PL-L2),
# also when it existed with a wider mode, and when created from the example.
file_mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
env="$work/mode.env"
printf '%s\n' 'API_PORT=7102' > "$env"
chmod 644 "$env"
ensure_compose_secrets "$env" no > /dev/null 2>&1
check "env file is mode 600 after ensure_compose_secrets" 600 "$(file_mode "$env")"
example="$work/mode.env.example"
printf '%s\n' 'JWT_SECRET=' > "$example"
chmod 644 "$example"
env="$work/mode-new.env"
(umask 022 && ensure_env_file "$env" "$example" > /dev/null)
check "env file created from the example is mode 600" 600 "$(file_mode "$env")"
env="$work/mode-host.env"
: > "$env"
chmod 644 "$env"
write_volume_secrets_to_env "$env" read_store > /dev/null 2>&1
check "env file is mode 600 after write_volume_secrets_to_env" 600 "$(file_mode "$env")"


# --- Database password (scripts/compose-secrets-env.sh) ---------------------------

# DATABASE_URL of .env points at the Compose database with its password, encoded, on POSTGRES_PORT.
env="$work/dburl.env"
cp "$SCRIPT_DIR/../.env.example" "$env"
out="$(write_database_url_to_env "$env" 'p@ss/w%1' 2>&1)"
check "the example DATABASE_URL gets the password" 'postgres://evtivity:p%40ss%2Fw%251@localhost:5433/evtivity' "$(env_file_value "$env" DATABASE_URL)"
check "writing DATABASE_URL prints no password" no "$([[ "$out" == *p@ss* || "$out" == *p%40* ]] && echo yes || echo no)"
printf '%s\n' 'POSTGRES_PORT=15433' >> "$env"
write_database_url_to_env "$env" second > /dev/null
check "DATABASE_URL uses POSTGRES_PORT" postgres://evtivity:second@localhost:15433/evtivity "$(env_file_value "$env" DATABASE_URL)"
for url in postgres://evtivity:x@db.example.com:5432/evtivity postgres://evtivity:x@localhost:5434/evtivity \
  postgres://other:x@localhost:5433/evtivity postgres://evtivity:x@localhost:5433/other; do
  printf 'DATABASE_URL=%s\n' "$url" > "$env"
  write_database_url_to_env "$env" second > /dev/null
  check "another database stays: $url" "$url" "$(env_file_value "$env" DATABASE_URL)"
done
: > "$env"
write_database_url_to_env "$env" second > /dev/null
check "a missing DATABASE_URL is written" postgres://evtivity:second@localhost:5433/evtivity "$(env_file_value "$env" DATABASE_URL)"

# Quotes, a query string and Windows line ends, as Compose and Node read them.
printf '%s\r\n' 'KEEP=1' 'POSTGRES_PORT="15433"' 'DATABASE_URL="postgres://evtivity:x@localhost:15433/evtivity?sslmode=disable"' > "$env"
write_database_url_to_env "$env" second > /dev/null
check "quoted URL with a query string and CRLF" 'postgres://evtivity:second@localhost:15433/evtivity?sslmode=disable' "$(env_file_value "$env" DATABASE_URL)"
check "one DATABASE_URL line" 1 "$(grep -c '^DATABASE_URL=' "$env")"
printf '%s\n' "A='x y'" 'B=""' 'C=a"b' > "$env"
check "env_file_value without quotes" 'x y||a"b' "$(env_file_value "$env" A)|$(env_file_value "$env" B)|$(env_file_value "$env" C)"
# The env file is replaced as a whole, through a link too, and no value is an argument of a program.
mkdir "$work/real"
printf 'A=1\nLAST=no line end' > "$work/real/file"
ln -s real/file "$work/link.env"
env_file_set "$work/link.env" A '\\n&"x"'
env_file_set "$work/link.env" NEW value
check "a linked env file stays a link" yes "$([ -L "$work/link.env" ] && echo yes || echo no)"
check "values are written as they are" "$(printf '%s\n' 'A=\\n&"x"' 'LAST=no line end' NEW=value)" "$(cat "$work/real/file")"
check "no temporary file is left" file "$(ls "$work/real")"
seen="$(PATH="$work/none:$PATH"; awk() { echo "$*"; }; sed() { echo "$*"; }; env_file_set "$work/link.env" A top-secret; true)"
check "env_file_set hands the value to no program" "" "$seen"
if [ "$(id -u)" != 0 ]; then
  chmod 500 "$work/real"
  set +e
  env_file_set "$work/link.env" A 2 2> /dev/null
  status=$?
  set -e
  chmod 700 "$work/real"
  check "an env file that cannot be written: fails and stays" "1 A=top-secret" "$status $(head -n 1 "$work/real/file")"
fi

# The services the change restarts are the ones that read the password.
check "the restarted services are the readers of the password" "api ocpi ocpp simulator worker" \
  "$(node -e 'import(process.argv[2]).then(({ GRANTS }) => console.log(Object.keys(GRANTS).filter((s) => GRANTS[s].includes("postgres_password_next") && s !== "migrate").sort().join(" ")))' -- x "$SCRIPT_DIR/../docker/compose-secrets/setup.mjs")"
check "the list of the script" "api ocpi ocpp simulator worker" "$(printf '%s\n' "${COMPOSE_DATABASE_SERVICES[@]}" | sort | tr '\n' ' ' | sed 's/ $//')"
check "docker-restart.sh runs secrets-setup before it starts a service without its dependencies" "secrets-setup up" \
  "$(sed -n 's/^"${COMPOSE\[@\]}" run .* \(secrets-setup\).*/\1/p; s/^"${COMPOSE\[@\]}" \(up\) -d --no-deps.*/\1/p' "$SCRIPT_DIR/docker-restart.sh" | tr '\n' ' ' | sed 's/ $//')"
check "docker-build.sh writes DATABASE_URL" 1 "$(grep -c 'compose-secrets-env.sh" --database-url' "$SCRIPT_DIR/docker-build.sh")"

# lan_portal_url_default: network access with a LAN IP saves the portal URL on
# the published portal port, an existing PORTAL_URL is kept, loopback saves nothing.
env="$work/portal-lan.env"
printf '%s\n' 'BIND_IP=0.0.0.0' > "$env"
out="$(unset PORTAL_URL; lan_portal_url_default "$env" 0.0.0.0 192.168.1.20 7101)"
check "network access saves the LAN portal URL" http://192.168.1.20:7101 "$(env_file_value "$env" PORTAL_URL)"
check "network access prints one line" 1 "$(printf '%s\n' "$out" | grep -c 'PORTAL_URL=http://192.168.1.20:7101')"
(unset PORTAL_URL; lan_portal_url_default "$env" 0.0.0.0 192.168.1.30 7101 > /dev/null)
check "a second run keeps the saved portal URL" http://192.168.1.20:7101 "$(env_file_value "$env" PORTAL_URL)"
env="$work/portal-own.env"
printf '%s\n' 'PORTAL_URL=https://portal.example.com' > "$env"
out="$(unset PORTAL_URL; lan_portal_url_default "$env" 0.0.0.0 192.168.1.20 7101)"
check "own PORTAL_URL in the env file kept" https://portal.example.com "$(env_file_value "$env" PORTAL_URL)"
check "own PORTAL_URL in the env file prints nothing" "" "$out"
env="$work/portal-shell.env"
: > "$env"
(PORTAL_URL=https://shell.example.com lan_portal_url_default "$env" 0.0.0.0 192.168.1.20 7101 > /dev/null)
check "PORTAL_URL from the shell writes nothing" "" "$(env_file_value "$env" PORTAL_URL)"
env="$work/portal-loopback.env"
: > "$env"
out="$(unset PORTAL_URL; lan_portal_url_default "$env" 127.0.0.1 192.168.1.20 7101)"
check "loopback saves no portal URL" "" "$(env_file_value "$env" PORTAL_URL)"
check "loopback prints nothing" "" "$out"
env="$work/portal-no-ip.env"
: > "$env"
(unset PORTAL_URL; lan_portal_url_default "$env" 0.0.0.0 "" 7101 > /dev/null)
check "no LAN IP saves no portal URL" "" "$(env_file_value "$env" PORTAL_URL)"
# docker-build.sh passes ${PORTAL_PORT:-7101}: the portal host port docker-compose.yml publishes.
check "docker-compose.yml publishes the portal on PORTAL_PORT, default 7101" 1 \
  "$(grep -cF "'\${BIND_IP:-127.0.0.1}:\${PORTAL_PORT:-7101}:8080'" "$SCRIPT_DIR/../docker-compose.yml")"

echo "docker-build: $passes passed, $failures failed"
[ "$failures" -eq 0 ]
