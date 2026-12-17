#!/usr/bin/env bash
# Checks that the *_PORT variables of docker-compose.yml move only host ports.
# The containers keep their fixed ports, which the csms and portal nginx proxies
# (api:7102), the simulator and the worker (ws://ocpp:7103) and the OCPI
# simulators (http://ocpi:7104) name. Renders the file with `docker compose
# config` (every profile, no .env, no override file) and moved host ports.
# Also checks the bind addresses: 127.0.0.1 without BIND_IP, the user-facing
# ports on 0.0.0.0 with BIND_IP=0.0.0.0, infrastructure ports always 127.0.0.1.
# Needs Docker Compose v2 and Node. Usage: bash scripts/compose-ports.test.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
: > "$work/empty.env"

# Host ports moved away from every default, so a container port taken from a
# host port variable shows up as a mismatch.
env -i PATH="$PATH" HOME="$HOME" \
  CSMS_PORT=17100 PORTAL_PORT=17101 API_PORT=17102 OCPP_PORT=17103 OCPI_PORT=17104 \
  OCPP_TLS_PORT=18443 OCPP_INSPECT_PORT=19229 POSTGRES_PORT=15433 REDIS_PORT=16379 \
  docker compose -f "$ROOT/docker-compose.yml" --project-directory "$ROOT" \
  --env-file "$work/empty.env" -p compose-ports-test --profile '*' \
  config --format json > "$work/config.json"

# Same render with BIND_IP=0.0.0.0, the LAN opt-in.
env -i PATH="$PATH" HOME="$HOME" BIND_IP=0.0.0.0 \
  docker compose -f "$ROOT/docker-compose.yml" --project-directory "$ROOT" \
  --env-file "$work/empty.env" -p compose-ports-test --profile '*' \
  config --format json > "$work/config-lan.json"

node - "$work/config.json" "$work/config-lan.json" <<'EOF'
const fs = require('node:fs');
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let failures = 0;
let passes = 0;
const check = (name, ok) => {
  if (ok) passes += 1;
  else {
    failures += 1;
    console.log(`FAIL: ${name}`);
  }
};

// service -> [host port, container port] for every moved variable.
const expected = {
  postgres: [[15433, 5432]],
  redis: [[16379, 6379]],
  api: [[17102, 7102]],
  ocpp: [
    [17103, 7103],
    [18443, 8443],
    [19229, 9229],
  ],
  csms: [[17100, 8080]],
  portal: [[17101, 8080]],
  ocpi: [[17104, 7104]],
};
for (const [svc, pairs] of Object.entries(expected)) {
  const ports = config.services[svc]?.ports ?? [];
  for (const [published, target] of pairs) {
    const hit = ports.find((p) => Number(p.published) === published);
    check(`${svc} publishes host ${published}`, hit !== undefined);
    if (hit) check(`${svc} host ${published} maps to container ${target}`, hit.target === target);
  }
}

// The services' own listen ports and the internal URLs stay fixed.
const fixedEnv = { API_PORT: '7102', OCPP_PORT: '7103', OCPI_PORT: '7104' };
const moved = ['17100', '17101', '17102', '17103', '17104', '18443', '19229', '15433', '16379'];
for (const [svc, def] of Object.entries(config.services)) {
  for (const [key, value] of Object.entries(def.environment ?? {})) {
    if (value == null) continue;
    const v = String(value);
    if (key in fixedEnv) check(`${svc} ${key} is ${fixedEnv[key]}`, v === fixedEnv[key]);
    // OCPI_BASE_URL is advertised to the host, so it follows the host port.
    if (key === 'OCPI_BASE_URL') {
      check(`${svc} OCPI_BASE_URL uses the host port`, v === 'http://localhost:17104');
      continue;
    }
    for (const port of moved) {
      check(`${svc} ${key} does not name host port ${port}`, !v.includes(`:${port}`));
    }
  }
}

// Bind addresses (owner decision 2026-12-17). Without BIND_IP every
// published port listens on 127.0.0.1 only. BIND_IP=0.0.0.0 opens the
// user-facing ports and leaves the infrastructure ports on 127.0.0.1.
// service -> container ports that bind BIND_IP.
const userFacing = {
  api: [7102],
  ocpp: [7103, 8443],
  csms: [8080],
  portal: [8080],
  ocpi: [7104],
  minio: [9000],
};
const isUserFacing = (svc, target) => (userFacing[svc] ?? []).includes(target);
for (const [svc, targets] of Object.entries(userFacing)) {
  for (const target of targets) {
    const ports = config.services[svc]?.ports ?? [];
    check(`${svc} publishes container port ${target}`, ports.some((p) => p.target === target));
  }
}
const lan = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
for (const [svc, def] of Object.entries(config.services)) {
  for (const p of def.ports ?? []) {
    check(`${svc} ${p.target} binds 127.0.0.1 by default (got ${p.host_ip})`, p.host_ip === '127.0.0.1');
  }
}
for (const [svc, def] of Object.entries(lan.services)) {
  for (const p of def.ports ?? []) {
    const want = isUserFacing(svc, p.target) ? '0.0.0.0' : '127.0.0.1';
    check(`${svc} ${p.target} binds ${want} with BIND_IP=0.0.0.0 (got ${p.host_ip})`, p.host_ip === want);
  }
}
// System Information shows the bind address Compose passes to the api.
check('api BIND_IP env is 127.0.0.1 by default', config.services.api?.environment?.BIND_IP === '127.0.0.1');
check('api BIND_IP env follows BIND_IP', lan.services.api?.environment?.BIND_IP === '0.0.0.0');

console.log(`compose-ports: ${passes} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
EOF
