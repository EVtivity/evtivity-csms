#!/usr/bin/env bash
# Checks the generated Docker Compose secrets (docker/compose-secrets):
# - setup.mjs writes each secret once, at full strength, never replaces or
#   prints one, refuses a corrupted file and a database without a settings key;
# - load.sh takes the environment value first, the generated file second, and
#   refuses a missing or corrupted file;
# - docker-compose.yml renders with no .env, every service that needs a secret
#   starts through load.sh after secrets-setup with the volume read-only, no
#   published value remains, and each command equals its Dockerfile CMD.
# Needs Node, Docker Compose v2 and a POSIX sh. Usage: bash scripts/compose-secrets.test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SETUP="$ROOT/docker/compose-secrets/setup.mjs"
LOAD="$ROOT/docker/compose-secrets/load.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

failures=0
passes=0
check() {
  local name="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    passes=$((passes + 1))
  else
    failures=$((failures + 1))
    echo "FAIL: $name: expected '$expected', got '$actual'"
  fi
}

NAMES=(jwt_secret settings_encryption_key redis_admin_password redis_api_password
  redis_ocpp_password redis_ocpi_password redis_worker_password redis_css_password
  minio_root_password)

setup() { # <secrets dir> <pgdata dir> [VAR=value...] (a clean environment plus these)
  local d="$1" p="$2"
  shift 2
  env -i PATH="$PATH" SECRETS_DIR="$d" PGDATA_DIR="$p" "$@" node "$SETUP"
}
is_hex64() { if [[ "$1" =~ ^[0-9a-f]{64}$ ]]; then echo yes; else echo no; fi; }
mode_of() { node -e 'process.stdout.write((require("fs").statSync(process.argv[1]).mode & 0o777).toString(8))' "$1"; }

# --- setup.mjs ---------------------------------------------------------------

# First start: every secret generated, 64 hex characters, read-only files in a private directory.
s="$work/s1" pg="$work/pg-empty"
mkdir -p "$pg"
out="$(setup "$s" "$pg" 2>&1)"
check "setup first start exits 0" 0 $?
for n in "${NAMES[@]}"; do
  check "setup generates $n" yes "$(is_hex64 "$(cat "$s/store/$n")")"
  check "$n mode is 400" 400 "$(mode_of "$s/store/$n")"
  # Never printed.
  check "setup output holds no $n value" no "$([[ "$out" == *"$(cat "$s/store/$n")"* ]] && echo yes || echo no)"
done
check "secrets directory mode is 700" 700 "$(mode_of "$s")"
check "store directory mode is 700" 700 "$(mode_of "$s/store")"
check "no temporary file left" 0 "$(find "$s" -name '.tmp-*' | wc -l | tr -d ' ')"

# Least privilege: each service's grants directory holds exactly its secrets, equal to the store.
grant_list() { ls -A "$s/grants/$1" | sort | tr '\n' ' '; }
want_of() {
  case "$1" in
    api) echo 'jwt_secret redis_api_password settings_encryption_key ' ;;
    ocpp) echo 'redis_ocpp_password settings_encryption_key ' ;;
    ocpi) echo 'redis_ocpi_password settings_encryption_key ' ;;
    worker) echo 'redis_worker_password settings_encryption_key ' ;;
    simulator) echo 'redis_css_password ' ;;
    migrate) echo 'settings_encryption_key ' ;;
    redis) echo 'redis_admin_password redis_api_password redis_css_password redis_ocpi_password redis_ocpp_password redis_worker_password ' ;;
    minio) echo 'minio_root_password ' ;;
  esac
}
SERVICES=(api migrate minio ocpi ocpp redis simulator worker)
check "grants directories" "api migrate minio minio-setup ocpi ocpp redis simulator worker " "$(ls "$s/grants" | sort | tr '\n' ' ')"
for svc in "${SERVICES[@]}"; do
  check "grants/$svc holds only its secrets" "$(want_of "$svc")" "$(grant_list "$svc")"
  check "grants/$svc mode is 700" 700 "$(mode_of "$s/grants/$svc")"
  for n in $(want_of "$svc"); do
    check "grants/$svc/$n equals the store" yes "$(cmp -s "$s/grants/$svc/$n" "$s/store/$n" && echo yes || echo no)"
    check "grants/$svc/$n mode is 400" 400 "$(mode_of "$s/grants/$svc/$n")"
  done
done
# A file outside the grant is removed on the next start.
cp "$s/store/jwt_secret" "$s/grants/simulator/jwt_secret"
setup "$s" "$pg" > /dev/null 2>&1
check "a file outside the grant is removed" "$(want_of simulator)" "$(grant_list simulator)"
distinct="$(for n in "${NAMES[@]}"; do cat "$s/store/$n"; echo; done | sort -u | wc -l | tr -d ' ')"
check "every secret is unique" 9 "$distinct"

# AUTH-I4: the MinIO client (no shell) gets only a derived config.json whose alias carries the
# stored root password, and the certs directories it would otherwise create.
check "grants/minio-setup holds the client configuration only" "certs config.json share " "$(grant_list minio-setup)"
check "grants/minio-setup/config.json mode is 400" 400 "$(mode_of "$s/grants/minio-setup/config.json")"
check "minio-setup alias uses the stored root password" yes "$(node -e '
  const [cfg, pw] = process.argv.slice(1).map((f) => require("fs").readFileSync(f, "utf8"));
  const a = JSON.parse(cfg).aliases.local;
  process.stdout.write(a.secretKey === pw && a.accessKey === "evtivity" && a.url === "http://minio:9000" ? "yes" : "no");
' "$s/grants/minio-setup/config.json" "$s/store/minio_root_password")"
check "minio-setup certs/CAs exists" yes "$([ -d "$s/grants/minio-setup/certs/CAs" ] && echo yes || echo no)"
check "minio-setup share exists" yes "$([ -d "$s/grants/minio-setup/share" ] && echo yes || echo no)"
# The MinIO images run as the Chainguard nonroot user: their grants belong to it (only root may
# chown, so the owners are checked against the list; the real run checks the containers read them).
check "MinIO grants belong to the nonroot user" '{"minio":65532,"minio-setup":65532}' \
  "$(node -e 'import(process.argv[2]).then((m) => process.stdout.write(JSON.stringify(m.GRANT_OWNERS)))' -- not-main "$SETUP")"

# Second start: nothing is replaced.
before="$(for n in "${NAMES[@]}"; do cat "$s/store/$n"; done)"
setup "$s" "$pg" > /dev/null 2>&1
after="$(for n in "${NAMES[@]}"; do cat "$s/store/$n"; done)"
check "second start keeps every secret" yes "$([ "$before" = "$after" ] && echo yes || echo no)"

# A corrupted file is refused and never replaced.
s="$work/s2"
mkdir -p "$s/store"
printf '%s' 'not a secret' > "$s/store/jwt_secret"
set +e
out="$(setup "$s" "$pg" 2>&1)"
status=$?
set -e
check "corrupted file refused" 1 "$status"
check "corrupted file kept as it was" 'not a secret' "$(cat "$s/store/jwt_secret")"
check "refusal names the file" yes "$([[ "$out" == *"jwt_secret is corrupted"* ]] && echo yes || echo no)"
check "refusal does not print the content" no "$([[ "$out" == *"not a secret"* ]] && echo yes || echo no)"

# A database without its settings key: refused, no new key (it could not decrypt the data).
s="$work/s3" pgfull="$work/pg-full"
mkdir -p "$pgfull"
echo 17 > "$pgfull/PG_VERSION"
set +e
setup "$s" "$pgfull" > "$work/out3" 2>&1
status=$?
set -e
check "database without a settings key refused" 1 "$status"
check "no settings key generated beside a database" no "$([ -e "$s/store/settings_encryption_key" ] && echo yes || echo no)"

# Any data in the database volume counts, whatever the layout (postgres 18 keeps PG_VERSION
# in a subfolder): refused without a settings key.
for layout in subfolder other; do
  s="$work/s3-$layout" pgx="$work/pg-$layout"
  mkdir -p "$pgx/18/docker"
  if [ "$layout" = subfolder ]; then echo 18 > "$pgx/18/docker/PG_VERSION"; else : > "$pgx/18/docker/base"; fi
  set +e
  setup "$s" "$pgx" > /dev/null 2>&1
  status=$?
  set -e
  check "database volume with data ($layout) and no settings key refused" 1 "$status"
done

# Values set in .env are stored on the first start (owner decision A): the database with its
# .env key is fine, and deleting .env later changes nothing.
s="$work/s4"
set +e
setup "$s" "$pgfull" SETTINGS_ENCRYPTION_KEY=env-settings-key-0123456789abcdef0123 \
  JWT_SECRET=env-jwt-secret-0123456789abcdef0123456789 REDIS_API_PASSWORD=env-api-password > "$work/out4" 2>&1
status=$?
set -e
check "settings key from the environment: start allowed" 0 "$status"
check "settings key from .env stored" yes "$([ "$(cat "$s/store/settings_encryption_key")" = env-settings-key-0123456789abcdef0123 ] && echo yes || echo no)"
check "JWT secret from .env stored" yes "$([ "$(cat "$s/store/jwt_secret")" = env-jwt-secret-0123456789abcdef0123456789 ] && echo yes || echo no)"
check "Redis password from .env stored" yes "$([ "$(cat "$s/store/redis_api_password")" = env-api-password ] && echo yes || echo no)"
check "other secrets still generated" yes "$(is_hex64 "$(cat "$s/store/redis_ocpp_password")")"
check "copied settings key reaches the api grant" yes "$(cmp -s "$s/store/settings_encryption_key" "$s/grants/api/settings_encryption_key" && echo yes || echo no)"
check "copy output names the source, not the value" no "$(grep -q env-settings-key "$work/out4" && echo yes || echo no)"
setup "$s" "$pgfull" > /dev/null 2>&1
check ".env deleted later: start allowed" 0 $?
check ".env deleted later: stored key unchanged" yes "$([ "$(cat "$s/store/settings_encryption_key")" = env-settings-key-0123456789abcdef0123 ] && echo yes || echo no)"
# PL-L3: .env is the value of record while set: a later JWT secret or Redis password replaces
# the store, so removing it from .env later keeps the new value, never the earlier one.
out="$(setup "$s" "$pgfull" JWT_SECRET=another-jwt-secret-0123456789abcdef012345 \
  REDIS_API_PASSWORD=rotated-api-password MINIO_ROOT_PASSWORD=rotated-minio-password 2>&1)"
check "a later .env JWT secret replaces the store" another-jwt-secret-0123456789abcdef012345 "$(cat "$s/store/jwt_secret")"
check "a later .env Redis password replaces the store" rotated-api-password "$(cat "$s/store/redis_api_password")"
check "a later .env MinIO password replaces the store" rotated-minio-password "$(cat "$s/store/minio_root_password")"
check "the replaced JWT secret reaches the api grant" another-jwt-secret-0123456789abcdef012345 "$(cat "$s/grants/api/jwt_secret")"
check "the replaced store file mode is 400" 400 "$(mode_of "$s/store/jwt_secret")"
check "the replace output names the variable, not the value" no "$([[ "$out" == *another-jwt* || "$out" == *rotated-* ]] && echo yes || echo no)"
check "the replace output names the source" yes "$([[ "$out" == *"replaced from JWT_SECRET jwt_secret"* ]] && echo yes || echo no)"
setup "$s" "$pgfull" > /dev/null 2>&1
check ".env value removed later: the rotated JWT secret stays" another-jwt-secret-0123456789abcdef012345 "$(cat "$s/store/jwt_secret")"
# The settings key is never replaced: load.sh refuses a different one (I3).
setup "$s" "$pgfull" SETTINGS_ENCRYPTION_KEY=another-settings-key-0123456789abcdef > /dev/null 2>&1
check "a later .env settings key never rewrites the store" env-settings-key-0123456789abcdef0123 "$(cat "$s/store/settings_encryption_key")"
# A later .env value that cannot be stored as one line is refused and changes nothing.
set +e
setup "$s" "$pgfull" "JWT_SECRET=has a space 0123456789abcdef0123456789" > /dev/null 2>&1
status=$?
set -e
check "a later .env value with spaces refused" 1 "$status"
check "a later .env value with spaces not stored" another-jwt-secret-0123456789abcdef012345 "$(cat "$s/store/jwt_secret")"

# A .env value that cannot be stored as one line is refused, not stored.
s="$work/s4b"
set +e
setup "$s" "$pg" "JWT_SECRET=has a space 0123456789abcdef0123456789" > /dev/null 2>&1
status=$?
set -e
check ".env value with spaces refused" 1 "$status"
check ".env value with spaces not stored" no "$([ -e "$s/store/jwt_secret" ] && echo yes || echo no)"

# A store file with a trailing line break is corrupted (the rule of load.sh and start.sh).
s="$work/s4c"
mkdir -p "$s/store"
printf '%s\n' "$(printf 'a%.0s' {1..64})" > "$s/store/jwt_secret"
set +e
setup "$s" "$pg" > /dev/null 2>&1
status=$?
set -e
check "store file with a line break refused" 1 "$status"

# Another run's temporary grant file is left alone by the cleanup.
s="$work/s1"
: > "$s/grants/api/.tmp-jwt_secret-other-run"
setup "$s" "$pg" > /dev/null 2>&1
check "another run's temporary file is kept" yes "$([ -e "$s/grants/api/.tmp-jwt_secret-other-run" ] && echo yes || echo no)"
rm -f "$s/grants/api/.tmp-jwt_secret-other-run"

# An existing settings key with a database: kept, start allowed (the normal restart).
setup "$work/s1" "$pgfull" > /dev/null 2>&1
check "existing settings key with a database: start allowed" 0 $?

# Two first starts at once: both succeed and agree.
s="$work/s5"
setup "$s" "$pg" > "$work/a" 2>&1 &
pa=$!
setup "$s" "$pg" > "$work/b" 2>&1 &
pb=$!
ra=0 rb=0
wait "$pa" || ra=$?
wait "$pb" || rb=$?
check "concurrent first starts succeed" "0 0" "$ra $rb"
for n in "${NAMES[@]}"; do
  check "concurrent $n valid" yes "$(is_hex64 "$(cat "$s/store/$n")")"
done

# --- load.sh -------------------------------------------------------------------

s="$work/s1/grants/api"
show='printf "%s|%s|%s|%s" "$JWT_SECRET" "$SETTINGS_ENCRYPTION_KEY" "$REDIS_URL" "${COMPOSE_REDIS_PASSWORD-unset}"'
load() { env -i PATH="$PATH" COMPOSE_SECRETS_DIR="$s" "$@" sh "$LOAD" sh -c "$show"; }

got="$(load COMPOSE_SECRETS='JWT_SECRET SETTINGS_ENCRYPTION_KEY' COMPOSE_REDIS_USER=api JWT_SECRET= SETTINGS_ENCRYPTION_KEY=)"
want="$(cat "$s/jwt_secret")|$(cat "$s/settings_encryption_key")|redis://api:$(cat "$s/redis_api_password")@redis:6379|unset"
check "load.sh takes the generated values" yes "$([ "$got" = "$want" ] && echo yes || echo no)"

# The api grant holds a JWT secret and a Redis password: the environment values win.
stored_key="$(cat "$s/settings_encryption_key")"
got="$(load COMPOSE_SECRETS='JWT_SECRET SETTINGS_ENCRYPTION_KEY' COMPOSE_REDIS_USER=api \
  JWT_SECRET=from-env-jwt-secret-0123456789abcdef SETTINGS_ENCRYPTION_KEY="$stored_key" \
  COMPOSE_REDIS_PASSWORD=from-env-redis)"
want="from-env-jwt-secret-0123456789abcdef|$stored_key|redis://api:from-env-redis@redis:6379|unset"
check "load.sh keeps the environment values" yes "$([ "$got" = "$want" ] && echo yes || echo no)"
# The simulator's grant has no settings key: asking for it fails.
s="$work/s1/grants/simulator"
set +e
load COMPOSE_SECRETS='SETTINGS_ENCRYPTION_KEY' > /dev/null 2>&1
status=$?
set -e
check "simulator grant has no settings key" 1 "$status"

s="$work/empty-secrets"
mkdir -p "$s"
set +e
out="$(load COMPOSE_SECRETS='JWT_SECRET' JWT_SECRET= 2>&1)"
status=$?
set -e
check "load.sh refuses a missing file" 1 "$status"
check "load.sh names the variable" yes "$([[ "$out" == *"JWT_SECRET is not set"* ]] && echo yes || echo no)"
check "load.sh does not run the command" no "$([[ "$out" == *'|'* ]] && echo yes || echo no)"

for case in space linebreak empty; do
  case "$case" in
    space) printf '%s' 'abc def0123456789' > "$s/jwt_secret" ;;
    linebreak) printf '%s\n' "$(printf 'a%.0s' {1..64})" > "$s/jwt_secret" ;;
    empty) : > "$s/jwt_secret" ;;
  esac
  set +e
  out="$(load COMPOSE_SECRETS='JWT_SECRET' 2>&1)"
  status=$?
  set -e
  check "load.sh refuses a file with $case" 1 "$status"
done
check "load.sh does not print a corrupted value" no "$([[ "$out" == *abc* ]] && echo yes || echo no)"

# L1: a settings key in .env that differs from the stored key is refused; the same key passes.
s="$work/s1/grants/worker"
set +e
out="$(load COMPOSE_SECRETS='SETTINGS_ENCRYPTION_KEY' SETTINGS_ENCRYPTION_KEY=other-key-0123456789abcdef0123456789 2>&1)"
status=$?
set -e
check "load.sh refuses a different settings key" 1 "$status"
check "load.sh names both sources" yes "$([[ "$out" == *"differs from the key stored"* ]] && echo yes || echo no)"
load COMPOSE_SECRETS='SETTINGS_ENCRYPTION_KEY' SETTINGS_ENCRYPTION_KEY="$(cat "$s/settings_encryption_key")" > /dev/null 2>&1
check "load.sh accepts the stored settings key from .env" 0 $?

# L4: the whole volume mounted (Docker Engine before 26 ignores the subpath) is refused.
s="$work/s1"
set +e
load COMPOSE_SECRETS='JWT_SECRET' JWT_SECRET=from-env-jwt-secret-0123456789abcdef > /dev/null 2>&1
status=$?
set -e
check "load.sh refuses the whole volume" 1 "$status"

# L5: published values start with a warning that names the variable only.
s="$work/s1/grants/api"
out="$(load COMPOSE_SECRETS='JWT_SECRET' JWT_SECRET=dev-secret-change-in-production COMPOSE_REDIS_USER=api \
  COMPOSE_REDIS_PASSWORD=api-dev-password 2>&1 > /dev/null)"
check "load.sh starts with a published value" 0 $?
check "load.sh warns on a published JWT secret" yes "$([[ "$out" == *"JWT_SECRET is a published"* ]] && echo yes || echo no)"
check "load.sh warns on a published Redis password" yes "$([[ "$out" == *"REDIS_API_PASSWORD is a published"* ]] && echo yes || echo no)"
check "load.sh warning holds no value" no "$([[ "$out" == *dev-secret-change* || "$out" == *api-dev-password* ]] && echo yes || echo no)"
s="$work/s1/grants/worker"
out="$(load COMPOSE_SECRETS='SETTINGS_ENCRYPTION_KEY' 2>&1 > /dev/null)"
check "load.sh does not warn on a generated value" "" "$out"

# I1: a name list is never expanded as a file pattern (J* would match JWT_SECRET here and
# load the api grant's JWT secret).
s="$work/s1/grants/api"
mkdir -p "$work/globdir"
: > "$work/globdir/JWT_SECRET"
set +e
(cd "$work/globdir" && load COMPOSE_SECRETS='J*' > /dev/null 2>&1)
status=$?
set -e
check "load.sh does not expand a pattern in COMPOSE_SECRETS" 1 "$status"

# M1: no Redis password on a command line (redis-cli reads REDISCLI_AUTH).
for f in docker-compose.yml docker/redis/start.sh scripts/docker-build.sh; do
  check "$f passes no redis-cli password argument" 0 "$(grep -cE -- '--pass |redis-cli[^|]* -a ' "$ROOT/$f" || true)"
done
if [ -d "$ROOT/internal-scripts" ]; then
  check "internal scripts pass no redis-cli password argument" 0 \
    "$(grep -rlE -- '--pass |redis-cli[^|]* -a ' "$ROOT/internal-scripts" | wc -l | tr -d ' ')"
fi

# --- docker/redis/start.sh (in the Redis image) ------------------------------------

redis_image="$(awk '/^  redis:/ { s = 1; next } s && /^    image:/ { print $2; exit }' "$ROOT/docker-compose.yml")"
start() { # <secrets dir> [VAR=value...]: prints the output and exit=<status>
  local d="$1"
  shift
  local args=()
  for a in "$@"; do args+=(-e "$a"); done
  docker run --rm --network none ${args[@]+"${args[@]}"} -v "$ROOT/docker/redis:/usr/local/etc/redis:ro" \
    -v "$d:/run/evtivity-secrets:ro" --entrypoint sh "$redis_image" \
    -c 'timeout 3 sh /usr/local/etc/redis/start.sh > /dev/null 2> /tmp/err; s=$?; cat /tmp/err; echo "exit=$s"' 2>&1
}
out="$(start "$work/s1/grants/redis")"
# Redis stops when the timeout ends: exit 0 (clean shutdown) or 143 (SIGTERM).
started() { [[ "$1" == *exit=0 || "$1" == *exit=143 ]] && [[ "$1" != *start.sh:\ [!w]* ]] && echo yes || echo no; }
check "start.sh starts Redis from the stored passwords" yes "$(started "$out")"
out="$(start "$work/s1")"
check "start.sh refuses the whole volume" yes "$([[ "$out" == *"Docker Engine 26"*exit=1 ]] && echo yes || echo no)"
mkdir -p "$work/redis-bad"
cp "$work/s1/grants/redis/"* "$work/redis-bad/"
chmod 600 "$work/redis-bad/"*
printf '%s\n' "$(printf 'a%.0s' {1..64})" > "$work/redis-bad/redis_ocpp_password"
out="$(start "$work/redis-bad")"
check "start.sh refuses a password file with a line break" yes "$([[ "$out" == *REDIS_OCPP_PASSWORD*exit=1 ]] && echo yes || echo no)"
out="$(start "$work/s1/grants/redis" REDIS_CSS_PASSWORD=css-dev-password)"
check "start.sh warns on a published password" yes "$([[ "$out" == *"password of css is a published"* ]] && echo yes || echo no)"
check "start.sh starts with a published password" yes "$(started "$out")"
check "start.sh warning holds no value" no "$([[ "$out" == *css-dev-password* ]] && echo yes || echo no)"
# A restart keeps /tmp: the file of the last start, owned by redis, is replaced by
# a new one, never reopened (the hard link keeps its inode from being reused).
out="$(docker run --rm --network none -v "$ROOT/docker/redis:/usr/local/etc/redis:ro" \
  -v "$work/s1/grants/redis:/run/evtivity-secrets:ro" --entrypoint sh "$redis_image" \
  -c 'acl=/tmp/users.acl; echo old > $acl; chown redis:redis $acl; ln $acl /tmp/old
    timeout 3 sh /usr/local/etc/redis/start.sh > /dev/null 2>&1
    [ "$(cat /tmp/old)" = old ] && grep -q "^user api " $acl && stat -c %U $acl' 2>&1)" || true
check "start.sh replaces the ACL file of the last start" redis "$out"

# --- docker-compose.yml ----------------------------------------------------------

: > "$work/empty.env"
render() { # <output> [VAR=value...]
  local outfile="$1"
  shift
  env -i PATH="$PATH" HOME="$HOME" "$@" \
    docker compose -f "$ROOT/docker-compose.yml" --project-directory "$ROOT" \
    --env-file "$work/empty.env" -p compose-secrets-test --profile '*' \
    config --format json > "$outfile"
}
render "$work/config.json"
check "docker compose config renders with no .env" 0 $?
render "$work/config-env.json" JWT_SECRET=env-jwt-value-0123456789abcdef0123456789 \
  SETTINGS_ENCRYPTION_KEY=env-settings-value-0123456789abcdef01 REDIS_OCPP_PASSWORD=env-ocpp-password \
  SMTP_HOST=smtp.example.com

node - "$ROOT" "$work/config.json" "$work/config-env.json" <<'EOF'
const fs = require('node:fs');
const path = require('node:path');
const [root, file, envFile] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
const withEnv = JSON.parse(fs.readFileSync(envFile, 'utf8'));
let failures = 0;
let passes = 0;
const check = (name, ok) => {
  if (ok) passes += 1;
  else {
    failures += 1;
    console.log(`FAIL: ${name}`);
  }
};

const LOAD = ['/bin/sh', '/usr/local/etc/evtivity-secrets/load.sh'];
// service -> [Dockerfile, secrets, Redis user]
const consumers = {
  migrate: ['packages/database/Dockerfile.dev', ['SETTINGS_ENCRYPTION_KEY'], null],
  api: ['packages/api/Dockerfile.dev', ['JWT_SECRET', 'SETTINGS_ENCRYPTION_KEY'], 'api'],
  ocpp: ['packages/ocpp/Dockerfile.dev', ['SETTINGS_ENCRYPTION_KEY'], 'ocpp'],
  ocpi: ['packages/ocpi/Dockerfile.dev', ['SETTINGS_ENCRYPTION_KEY'], 'ocpi'],
  worker: ['packages/worker/Dockerfile.dev', ['SETTINGS_ENCRYPTION_KEY'], 'worker'],
  simulator: ['packages/css/Dockerfile.dev', [], 'css'],
};
const waitsForSetup = (def) =>
  def.depends_on?.['secrets-setup']?.condition === 'service_completed_successfully';
const secretMounts = (def) => (def.volumes ?? []).filter((v) => v.type === 'volume' && v.source === 'secrets');
const mountsSecrets = (def, target, readOnly) =>
  secretMounts(def).some((v) => v.target === target && Boolean(v.read_only) === readOnly);
// Least privilege: exactly one read-only mount of the service's own grants directory.
const mountsOnlyGrant = (def, svc) => {
  const mounts = secretMounts(def);
  return (
    mounts.length === 1 &&
    mounts[0].target === '/run/evtivity-secrets' &&
    mounts[0].read_only === true &&
    mounts[0].volume?.subpath === `grants/${svc}`
  );
};
const { GRANTS } = require(path.join(root, 'docker/compose-secrets/setup.mjs'));
// Compose prints a literal $ as $$ in its rendered output.
const unescape = (args) => args.map((a) => a.replaceAll('$$', '$'));

for (const [svc, [dockerfile, secrets, redisUser]] of Object.entries(consumers)) {
  const def = config.services[svc];
  check(`${svc} exists`, def !== undefined);
  if (!def) continue;
  check(`${svc} starts through load.sh`, JSON.stringify(def.entrypoint) === JSON.stringify(LOAD));
  const cmdLine = fs
    .readFileSync(path.join(root, dockerfile), 'utf8')
    .split('\n')
    .find((l) => l.startsWith('CMD '));
  const cmd = JSON.parse(cmdLine.slice(4));
  check(`${svc} command equals the ${dockerfile} CMD`, JSON.stringify(unescape(def.command)) === JSON.stringify(cmd));
  check(`${svc} waits for secrets-setup`, waitsForSetup(def));
  check(`${svc} mounts only its own grants directory, read-only`, mountsOnlyGrant(def, svc));
  // Its grant is exactly what it reads: no secret outside its list.
  const needs = [...secrets.map((n) => n.toLowerCase()), ...(redisUser ? [`redis_${redisUser}_password`] : [])];
  check(`${svc} grant equals its secrets`, [...(GRANTS[svc] ?? [])].sort().join(' ') === needs.sort().join(' '));
  const env = def.environment ?? {};
  check(`${svc} COMPOSE_SECRETS`, (env.COMPOSE_SECRETS ?? '').split(' ').filter(Boolean).sort().join(' ') === [...secrets].sort().join(' '));
  for (const name of secrets) check(`${svc} ${name} is empty without .env`, env[name] === '');
  check(`${svc} has no REDIS_URL of its own`, env.REDIS_URL === undefined);
  check(`${svc} Redis user`, (env.COMPOSE_REDIS_USER ?? null) === redisUser);
  if (redisUser) check(`${svc} Redis password empty without .env`, env.COMPOSE_REDIS_PASSWORD === '');
}

// No other service may read a secret without the loader (secrets-setup stores them).
for (const [svc, def] of Object.entries(config.services)) {
  if (svc === 'secrets-setup') continue;
  const env = def.environment ?? {};
  for (const key of ['JWT_SECRET', 'SETTINGS_ENCRYPTION_KEY', 'COMPOSE_SECRETS', 'COMPOSE_REDIS_USER']) {
    if (key in env) check(`${svc} reading ${key} is a known consumer`, svc in consumers);
  }
  if (env.REDIS_URL !== undefined) check(`${svc} sets no REDIS_URL with a password`, false);
}

const setup = config.services['secrets-setup'];
check('secrets-setup has no network', setup.network_mode === 'none');
check('secrets-setup writes the secrets volume', mountsSecrets(setup, '/secrets', false));
// L2: the guard reads the same volume Postgres keeps its data in.
const pgMount = (config.services.postgres.volumes ?? []).find((v) => v.target === '/var/lib/postgresql/data');
const setupPg = (setup.volumes ?? []).find((v) => v.target === '/pgdata');
check('postgres keeps its data in a named volume', pgMount?.type === 'volume' && Boolean(pgMount?.source));
check(
  'secrets-setup reads the Postgres data volume read-only',
  setupPg?.type === 'volume' && setupPg.source === pgMount?.source && setupPg.read_only === true,
);
// M1: no Redis password on the healthcheck command line.
const health = config.services.redis.healthcheck.test.join(' ');
check('redis healthcheck passes the password in REDISCLI_AUTH', health.includes('REDISCLI_AUTH='));
check('redis healthcheck has no --pass or -a', !/--pass\b|\s-a\s/.test(health));
check('secrets-setup image pinned by digest', /@sha256:[0-9a-f]{64}$/.test(setup.image));
check('postgres waits for secrets-setup', waitsForSetup(config.services.postgres));
check('redis waits for secrets-setup', waitsForSetup(config.services.redis));
check('redis mounts only its own grants directory, read-only', mountsOnlyGrant(config.services.redis, 'redis'));
check(
  'redis grant is the Redis passwords only',
  [...GRANTS.redis].sort().join(' ') ===
    ['admin', 'api', 'css', 'ocpi', 'ocpp', 'worker'].map((u) => `redis_${u}_password`).join(' '),
);
// Only secrets-setup sees the whole volume; every other mount is a grants subpath.
for (const [svc, def] of Object.entries(config.services)) {
  if (svc === 'secrets-setup') continue;
  for (const v of secretMounts(def)) {
    check(`${svc} mounts a grants directory, not the whole secrets volume`, /^grants\/[a-z-]+$/.test(v.volume?.subpath ?? ''));
    check(`${svc} grants mount is its own`, v.volume?.subpath === `grants/${svc}` && svc in GRANTS);
  }
}
check('every grant has a service', Object.keys(GRANTS).every((svc) => svc in config.services));
for (const u of ['ADMIN', 'API', 'OCPP', 'OCPI', 'WORKER', 'CSS']) {
  check(`redis REDIS_${u}_PASSWORD empty without .env`, config.services.redis.environment[`REDIS_${u}_PASSWORD`] === '');
}
// Owner decision A: secrets-setup gets every .env value to store it on the first start.
const STORED = ['JWT_SECRET', 'SETTINGS_ENCRYPTION_KEY', 'MINIO_ROOT_PASSWORD', ...['ADMIN', 'API', 'OCPP', 'OCPI', 'WORKER', 'CSS'].map((u) => `REDIS_${u}_PASSWORD`)];

// AUTH-I4: MinIO reads its root password from its own grant, never a value in the file.
const minio = config.services.minio;
check('minio reads the root password file of its grant', minio.environment.MINIO_ROOT_PASSWORD_FILE === '/run/evtivity-secrets/minio_root_password');
check('minio has no root password value', !('MINIO_ROOT_PASSWORD' in minio.environment));
check('minio mounts only its own grants directory, read-only', mountsOnlyGrant(minio, 'minio'));
check('minio waits for secrets-setup', waitsForSetup(minio));
const minioSetup = config.services['minio-setup'];
check('minio-setup reads its alias from its grant', JSON.stringify(minioSetup.command.slice(0, 2)) === JSON.stringify(['--config-dir', '/run/evtivity-secrets']));
check('minio-setup has no MC_HOST with a password', !Object.keys(minioSetup.environment ?? {}).some((k) => k.startsWith('MC_HOST')));
check('minio-setup mounts only its own grants directory, read-only', mountsOnlyGrant(minioSetup, 'minio-setup'));
check('minio-setup waits for secrets-setup', waitsForSetup(minioSetup));
for (const name of STORED) check(`secrets-setup ${name} empty without .env`, setup.environment[name] === '');

// No published secret anywhere in the rendered file.
const text = JSON.stringify(config.services);
for (const known of [
  '-dev-password',
  'dev-secret-change-in-production',
  'dev-jwt-secret-change-in-production',
  'dev-encryption-key-32chars-long',
  'evtivity-minio',
]) {
  check(`no published value ${known}`, !text.includes(known));
}

// A value from .env or the shell wins.
check('.env JWT_SECRET reaches api', withEnv.services.api.environment.JWT_SECRET === 'env-jwt-value-0123456789abcdef0123456789');
check(
  '.env settings key reaches worker',
  withEnv.services.worker.environment.SETTINGS_ENCRYPTION_KEY === 'env-settings-value-0123456789abcdef01',
);
check(
  '.env settings key reaches secrets-setup',
  withEnv.services['secrets-setup'].environment.SETTINGS_ENCRYPTION_KEY === 'env-settings-value-0123456789abcdef01',
);
check('.env Redis password reaches secrets-setup', withEnv.services['secrets-setup'].environment.REDIS_OCPP_PASSWORD === 'env-ocpp-password');
check('.env Redis password reaches ocpp', withEnv.services.ocpp.environment.COMPOSE_REDIS_PASSWORD === 'env-ocpp-password');
check('.env Redis password reaches redis', withEnv.services.redis.environment.REDIS_OCPP_PASSWORD === 'env-ocpp-password');
for (const svc of ['api', 'ocpp', 'worker']) {
  check(`${svc} sends mail to Mailpit by default`, config.services[svc].environment.SMTP_HOST === 'mailpit');
  check(`.env SMTP_HOST reaches ${svc}`, withEnv.services[svc].environment.SMTP_HOST === 'smtp.example.com');
}

console.log(`compose config: ${passes} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
EOF
config_status=$?

echo "compose secrets scripts: $passes passed, $failures failed"
[ "$failures" -eq 0 ] && [ "$config_status" -eq 0 ]
