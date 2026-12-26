#!/usr/bin/env bash
# Sourced by scripts/docker-build.sh, scripts/ensure-env.sh and
# scripts/compose-secrets-env.sh (tests:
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
# The password of every Compose database made before it was generated.
COMPOSE_LEGACY_DATABASE_PASSWORD='evtivity'
# The running services that sign in to the database (setup.mjs GRANTS).
COMPOSE_DATABASE_SERVICES=(api ocpp ocpi worker simulator)

# Prints the value of KEY in the env file (the last assignment wins), or nothing.
# Without surrounding quotes and Windows line ends, as Compose and Node read it.
env_file_value() {
  local file="$1" key="$2" line value=''
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in "$key="*) value="${line#*=}" ;; *) continue ;; esac
    value="${value%$'\r'}"
    case "$value" in
      \"*\" | \'*\') value="${value:1:${#value}-2}" ;;
    esac
  done < "$file"
  [ -z "$value" ] || printf '%s\n' "$value"
}

# Prints the file a symbolic link leads to, or the file itself.
env_file_target() {
  local file="$1" link
  while [ -L "$file" ]; do
    link="$(readlink "$file")"
    case "$link" in /*) file="$link" ;; *) file="$(dirname "$file")/$link" ;; esac
  done
  printf '%s\n' "$file"
}

# Sets KEY=VALUE in the env file: replaces every assignment of KEY, or appends one.
# The new file is written beside the old one and renamed, so an interrupted run or a
# full disk leaves the old one. The value reaches no other program (its arguments
# would show in the process list). The env file holds the generated secrets, so it
# is left readable by its owner only (mode 600).
env_file_set() {
  local file key="$2" value="$3" tmp line found=no failed=no
  file="$(env_file_target "$1")"
  tmp="$(mktemp "$file.XXXXXX" 2> /dev/null)" || {
    echo "Error: $file could not be written." >&2
    return 1
  }
  # Keeps the owner when root runs this.
  if [ -f "$file" ]; then cp -p "$file" "$tmp" || failed=yes; fi
  chmod 600 "$tmp" || failed=yes
  {
    if [ -f "$file" ]; then
      while IFS= read -r line || [ -n "$line" ]; do
        case "$line" in
          "$key="*)
            found=yes
            line="$key=$value"
            ;;
        esac
        printf '%s\n' "$line" || failed=yes
      done < "$file" || failed=yes
    fi
    if [ "$found" = no ]; then printf '%s\n' "$key=$value" || failed=yes; fi
  } 2> /dev/null > "$tmp" || failed=yes
  if [ "$failed" = yes ] || ! mv -f "$tmp" "$file"; then
    rm -f "$tmp"
    echo "Error: $file could not be written." >&2
    return 1
  fi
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

# --- Database password -----------------------------------------------------------
# The secrets volume holds the password of the Compose database (postgres_password,
# docker/compose-secrets/setup.mjs). The functions below take the way to reach the
# stack as command names, so the tests run them without Docker:
#   <reader> <file>           prints a stored value, fails when there is none
#   <setup> <arguments...>    runs setup.mjs on the secrets volume (stdin passed on)
#   <opens>                   reads a password on stdin: does the database accept it?
#   <sql>                     runs the SQL on stdin in the database container, where the
#                             local socket needs no password
#   <restart>                 restarts the running services that use the database

# Prints $1 percent-encoded for a URL. Also safe unquoted in an env file.
url_encode() {
  local LC_ALL=C text="$1" out='' c i
  for ((i = 0; i < ${#text}; i++)); do
    c="${text:i:1}"
    case "$c" in
      [a-zA-Z0-9._~-]) out+="$c" ;;
      *) out+="$(printf '%%%02X' "'$c")" ;;
    esac
  done
  printf '%s' "$out"
}

# write_database_url_to_env <env file> <password>
#
# Points DATABASE_URL at the Compose database for processes on the host. A URL
# that names another database (host, port, user or name) is kept.
write_database_url_to_env() {
  local file="$1" password="$2" url port rest query=''
  url="$(env_file_value "$file" DATABASE_URL)"
  port="$(env_file_value "$file" POSTGRES_PORT)"
  port="${port:-5433}"
  if [ -n "$url" ]; then
    rest="${url##*@}"
    case "$rest" in *\?*) query="?${rest#*\?}" ;; esac
    rest="${rest%%\?*}"
    case "$url" in postgres://evtivity:*@* | postgresql://evtivity:*@*) ;; *) rest='' ;; esac
    case "$rest" in
      "localhost:$port/evtivity" | "127.0.0.1:$port/evtivity" | localhost:5433/evtivity | 127.0.0.1:5433/evtivity) ;;
      *)
        echo "DATABASE_URL in $file names another database and stays as it is."
        return 0
        ;;
    esac
  fi
  env_file_set "$file" DATABASE_URL "postgres://evtivity:$(url_encode "$password")@localhost:$port/evtivity$query" || return 1
  echo "Wrote DATABASE_URL into $file."
}

# find_database_password <reader> <opens>
#
# Sets DATABASE_PASSWORD to the first password the database accepts: the stored one,
# the new one of a change that is not finished, the others the store keeps, then the
# fixed one of earlier versions. Fails when it accepts none.
find_database_password() {
  local reader="$1" opens="$2" value
  while IFS= read -r value; do
    [ -n "$value" ] || continue
    if printf '%s\n' "$value" | "$opens"; then
      DATABASE_PASSWORD="$value"
      return 0
    fi
  done << LIST
$("$reader" postgres_password)
$("$reader" postgres_password_next)
$("$reader" postgres_password_others)
$COMPOSE_LEGACY_DATABASE_PASSWORD
LIST
  return 1
}

# settle_database_password <reader> <setup> <opens> <restart>
#
# Stores the password the database accepts: after an interrupted change, with a
# POSTGRES_PASSWORD that differs, or beside an earlier backup. When the stored one was
# wrong, the running services are restarted first: they may hold it too. Fails when
# the database accepts none.
settle_database_password() {
  local reader="$1" setup="$2" opens="$3" restart="$4" stored
  find_database_password "$reader" "$opens" || return 1
  stored="$("$reader" postgres_password || true)"
  if [ "$stored" != "$DATABASE_PASSWORD" ]; then
    "$restart" || return 1
  elif ! "$reader" postgres_password_next > /dev/null && ! "$reader" postgres_password_others > /dev/null; then
    return 0
  fi
  printf '%s' "$DATABASE_PASSWORD" | "$setup" database-password store
}

# change_database_password <reader> <setup> <opens> <sql> <restart>
#
# Gives the database the password on stdin, or a random one when stdin is empty.
# The new password is stored beside the current one first, then the database takes
# it, then the services restart with it, and only then it becomes the stored one.
# Interrupted at any point, a starting service finds the right one
# (docker/compose-secrets/database-url.mjs), and the next run sees that the stored
# one is wrong, restarts the services and finishes. Prints no password.
change_database_password() {
  local reader="$1" setup="$2" opens="$3" sql="$4" restart="$5" value q="'"
  "$setup" database-password begin || return 1
  value="$("$reader" postgres_password_next)" || return 1
  # The statement never reaches the Postgres log, also not when it fails.
  {
    echo "SET log_statement = 'none'; SET log_min_duration_statement = -1; SET log_min_error_statement = 'panic';"
    printf "ALTER ROLE evtivity PASSWORD '%s';\n" "${value//$q/$q$q}"
  } | "$sql" && printf '%s\n' "$value" | "$opens" && "$restart" &&
    printf '%s' "$value" | "$setup" database-password store || {
    echo "Error: the change of the password did not finish. Run the command again." >&2
    return 1
  }
}
