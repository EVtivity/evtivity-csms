#!/usr/bin/env bash
# Sourced by scripts/docker-build.sh and scripts/ensure-env.sh (tests:
# scripts/docker-build.test.sh).
#
# ensure_compose_secrets <env file> <database volume exists: yes|no>
#   [secrets volume exists: yes|no, default no]
#
# Without these values docker-compose.yml uses the secrets its secrets-setup
# service generates into the <project>_secrets volume. This writes them into
# the env file instead, so host processes (npm run dev:*) can use them:
# - JWT_SECRET: a new random value when it is missing, shorter than 32
#   characters or a published example value. Everyone signs in again.
# - SETTINGS_ENCRYPTION_KEY: a new random value when it is missing or a
#   published example value, except when the database volume already exists:
#   the stored credentials are encrypted with the earlier built-in key, which a
#   new key cannot decrypt. Then it writes or keeps that built-in value and
#   prints a warning. While the secrets volume exists, the settings key in the
#   env file is never written or changed: the volume stores the key of record
#   and the services refuse a different one.
# - REDIS_ADMIN_PASSWORD: a new random value when it is missing or the Compose
#   default. A REDIS_URL that still names the default user or the old admin
#   password is pointed at the admin user with it on localhost:REDIS_PORT
#   (default 6379), for npm run dev:* on the host.
# - REDIS_API_PASSWORD, REDIS_OCPP_PASSWORD, REDIS_OCPI_PASSWORD,
#   REDIS_WORKER_PASSWORD, REDIS_CSS_PASSWORD: a new random value when missing
#   or the published `<user>-dev-password` Compose default, so a compromised
#   container on the Compose network cannot sign in as another service
#   Redis loads them when its container is recreated.
#
# Values are 64 hexadecimal characters from `openssl rand -hex 32`.

COMPOSE_BUILTIN_SETTINGS_KEY='dev-encryption-key-32chars-long!'
COMPOSE_KNOWN_JWT_SECRETS=('dev-secret-change-in-production' 'dev-jwt-secret-change-in-production!!')
COMPOSE_DEFAULT_REDIS_ADMIN_PASSWORD='admin-dev-password'

# Prints the value of KEY in the env file (the last assignment wins), or nothing.
env_file_value() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  awk -v k="$key" '
    index($0, k "=") == 1 { v = substr($0, length(k) + 2) }
    END { if (v != "") print v }
  ' "$file"
}

# Sets KEY=VALUE in the env file: replaces every assignment of KEY, or appends one.
# The env file holds the generated secrets, so it is left readable by its owner
# only (mode 600, platform review PL-L2).
env_file_set() {
  local file="$1" key="$2" value="$3" tmp
  tmp="$(mktemp)"
  if [ -f "$file" ] && grep -q "^$key=" "$file"; then
    awk -v k="$key" -v v="$value" '
      index($0, k "=") == 1 { print k "=" v; next }
      { print }
    ' "$file" > "$tmp"
  else
    { [ -f "$file" ] && cat "$file"; printf '%s=%s\n' "$key" "$value"; } > "$tmp"
  fi
  (umask 077 && cat "$tmp" > "$file")
  chmod 600 "$file"
  rm -f "$tmp"
}

# Prints the Compose project name: COMPOSE_PROJECT_NAME from the shell, else
# from the env file, else evtivity (the `name:` of docker-compose.yml). Compose
# reads COMPOSE_PROJECT_NAME the same way, so the volume names match.
# lan_portal_url_default <env file> <bind ip> <lan ip> <portal host port>
# With network access (bind IP other than 127.0.0.1) and a known LAN IP, saves
# PORTAL_URL=http://<lan ip>:<port> in the env file, so portal links and the
# dynamic QR code URL template reach the portal from other devices instead of
# the docker-compose.yml default http://localhost:7101. A PORTAL_URL already set
# in the environment or the env file is never changed. Prints one line when it
# saves the value.
lan_portal_url_default() {
  local file="$1" bind_ip="$2" lan_ip="$3" port="$4" url
  [ "$bind_ip" != "127.0.0.1" ] || return 0
  [ -n "$lan_ip" ] || return 0
  [ -z "${PORTAL_URL:-}" ] || return 0
  [ -z "$(env_file_value "$file" PORTAL_URL)" ] || return 0
  url="http://$lan_ip:$port"
  env_file_set "$file" PORTAL_URL "$url"
  echo "Saved PORTAL_URL=$url in .env (portal links and QR codes use the LAN IP)."
}

compose_project_name() {
  local file="$1" name="${COMPOSE_PROJECT_NAME:-}"
  [ -n "$name" ] || name="$(env_file_value "$file" COMPOSE_PROJECT_NAME)"
  printf '%s\n' "${name:-evtivity}"
}

# Copies the example file to the env file when the env file does not exist,
# readable by its owner only (it receives the generated secrets, PL-L2).
ensure_env_file() {
  local file="$1" example="$2"
  if [ ! -f "$file" ]; then
    (umask 077 && cp "$example" "$file")
    chmod 600 "$file"
    echo "Created $(basename "$file") from $(basename "$example")."
  fi
}

compose_random_secret() {
  openssl rand -hex 32
}

ensure_compose_secrets() {
  local file="$1" volume_exists="$2" secrets_volume="${3:-no}" jwt key admin redis_url redis_port known=no k
  jwt="$(env_file_value "$file" JWT_SECRET)"
  for k in "${COMPOSE_KNOWN_JWT_SECRETS[@]}"; do [ "$jwt" = "$k" ] && known=yes; done
  if [ -z "$jwt" ] || [ "${#jwt}" -lt 32 ] || [ "$known" = yes ]; then
    env_file_set "$file" JWT_SECRET "$(compose_random_secret)"
    echo "Generated JWT_SECRET in $file (everyone signs in again)."
  fi

  key="$(env_file_value "$file" SETTINGS_ENCRYPTION_KEY)"
  if [ "$secrets_volume" = yes ]; then
    # The secrets volume holds the key the stored credentials use (copied from
    # .env or generated on the first start). A new key here would differ from
    # it, and the services refuse a different key.
    if [ -z "$key" ]; then
      echo "SETTINGS_ENCRYPTION_KEY stays out of $file: the stack uses the key stored in its secrets volume (scripts/compose-secrets-env.sh copies it for host processes)."
    elif [ "$key" = "$COMPOSE_BUILTIN_SETTINGS_KEY" ]; then
      echo "Warning: SETTINGS_ENCRYPTION_KEY is the published built-in value, kept because the secrets volume stores it." >&2
    fi
  elif [ "$volume_exists" = yes ]; then
    if [ -z "$key" ]; then
      env_file_set "$file" SETTINGS_ENCRYPTION_KEY "$COMPOSE_BUILTIN_SETTINGS_KEY"
      key="$COMPOSE_BUILTIN_SETTINGS_KEY"
    fi
    if [ "$key" = "$COMPOSE_BUILTIN_SETTINGS_KEY" ]; then
      echo "Warning: SETTINGS_ENCRYPTION_KEY is the published built-in value, kept because the" >&2
      echo "  database volume already exists and its stored credentials are encrypted with it." >&2
      echo "  Anyone with a database copy can decrypt them. To change it, wipe the data" >&2
      echo "  (answer y to the restart question) and enter the credentials again." >&2
    fi
  elif [ -z "$key" ] || [ "$key" = "$COMPOSE_BUILTIN_SETTINGS_KEY" ]; then
    env_file_set "$file" SETTINGS_ENCRYPTION_KEY "$(compose_random_secret)"
    echo "Generated SETTINGS_ENCRYPTION_KEY in $file."
  fi

  admin="$(env_file_value "$file" REDIS_ADMIN_PASSWORD)"
  if [ -z "$admin" ] || [ "$admin" = "$COMPOSE_DEFAULT_REDIS_ADMIN_PASSWORD" ]; then
    admin="$(compose_random_secret)"
    env_file_set "$file" REDIS_ADMIN_PASSWORD "$admin"
    echo "Generated REDIS_ADMIN_PASSWORD in $file."
  fi
  local user name value
  for user in api ocpp ocpi worker css; do
    name="REDIS_$(printf '%s' "$user" | tr '[:lower:]' '[:upper:]')_PASSWORD"
    value="$(env_file_value "$file" "$name")"
    if [ -z "$value" ] || [ "$value" = "$user-dev-password" ]; then
      env_file_set "$file" "$name" "$(compose_random_secret)"
      echo "Generated $name in $file."
    fi
  done

  # The host port of the Compose Redis, which REDIS_PORT moves.
  redis_port="$(env_file_value "$file" REDIS_PORT)"
  redis_url="$(env_file_value "$file" REDIS_URL)"
  case "$redis_url" in
    '' | redis://localhost:6379 | redis://127.0.0.1:6379 | "redis://admin:$COMPOSE_DEFAULT_REDIS_ADMIN_PASSWORD@localhost:6379")
      env_file_set "$file" REDIS_URL "redis://admin:$admin@localhost:${redis_port:-6379}"
      ;;
  esac
}

# write_volume_secrets_to_env <env file> <reader>
#
# For processes started on the host (npm run dev:*) next to a stack whose
# secrets live in its secrets volume: writes the stored settings key and Redis
# admin password into the env file, and points REDIS_URL at the admin user.
# <reader> is a command that prints the stored value of a secrets file name
# (settings_encryption_key) or fails. A settings key already in the env file
# must equal the stored one (else nothing is written: the stack would refuse
# it); a Redis admin password already there is kept, since the stack uses it.
# Prints names only, never a value.
write_volume_secrets_to_env() {
  local file="$1" reader="$2" key admin current port
  key="$("$reader" settings_encryption_key)" || { echo "Error: no stored settings key." >&2; return 1; }
  current="$(env_file_value "$file" SETTINGS_ENCRYPTION_KEY)"
  if [ -n "$current" ] && [ "$current" != "$key" ]; then
    echo "Error: SETTINGS_ENCRYPTION_KEY in $file differs from the key stored in the secrets volume. Nothing written." >&2
    return 1
  fi
  admin="$(env_file_value "$file" REDIS_ADMIN_PASSWORD)"
  if [ -z "$admin" ]; then
    admin="$("$reader" redis_admin_password)" || { echo "Error: no stored Redis admin password." >&2; return 1; }
    env_file_set "$file" REDIS_ADMIN_PASSWORD "$admin"
  fi
  [ -n "$current" ] || env_file_set "$file" SETTINGS_ENCRYPTION_KEY "$key"
  port="$(env_file_value "$file" REDIS_PORT)"
  env_file_set "$file" REDIS_URL "redis://admin:$admin@localhost:${port:-6379}"
  echo "Wrote SETTINGS_ENCRYPTION_KEY, REDIS_ADMIN_PASSWORD and REDIS_URL into $file."
}
