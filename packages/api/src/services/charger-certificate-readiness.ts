// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the setup of charger certificates still needs, for the setup card. A client certificate
// works only when the TLS connection of the charger ends in the OCPP server itself (services
// charger-address.ts).

import type { OcppProcessConfig } from '@evtivity/database';
import { client, everyOcppProcessTrusts, getOcppFleetHealth } from '@evtivity/database';
import { decryptSettingOrNull } from '@evtivity/lib';
import { LC_CSMS_ROOT_CA_SETTING_KEY } from '@evtivity/lib/local-controller-setup-code';
import {
  probeChargerAddress,
  stationTlsUrl,
  whereAddressLeads,
} from '@evtivity/services/charger-address';
import type { Probe } from '@evtivity/services/charger-address';
import { readSigningAuthority } from '@evtivity/services/charger-authority';
import { rootFingerprint, serverRoot } from '@evtivity/services/charger-roots';
import { config } from '../lib/config.js';

export const READINESS_CHECKS = [
  'tls',
  'address',
  'direct',
  'server_root',
  'authority',
  'trust',
] as const;
export const READINESS_REASONS = [
  'no_server',
  'no_tls',
  'no_address',
  'not_encrypted',
  'unreachable',
  'encryption_ends_before',
  'other_host',
  'wildcard',
  'root_unknown',
  'roots_differ',
  'no_authority',
  'authority_ended',
  'key_unreadable',
  'not_trusted_yet',
] as const;
type Reason = (typeof READINESS_REASONS)[number];

export interface ReadinessCheck {
  check: (typeof READINESS_CHECKS)[number];
  /** `problem` and `waiting` keep certificates from working; a `warning` does not. */
  state: 'ok' | 'waiting' | 'warning' | 'problem';
  reason: Reason | null;
  /** The web address, or the OCPP server processes it is about. */
  detail: string | null;
}

export interface ReadinessFacts {
  processes: {
    instanceId: string;
    config?:
      | Pick<OcppProcessConfig, 'tlsEnabled' | 'trustedAuthorities' | 'serverCertificate'>
      | null
      | undefined;
  }[];
  /** OCPP_STATION_TLS_URL, as the OCPP servers have it. */
  tlsUrl: string | null;
  /** Null when nothing was asked. */
  probe: Probe | 'unreachable' | null;
  serverRoot: { agreed: boolean; pem: string | null };
  authority: { fingerprint: string; validTo: Date; keyReadable: boolean } | null;
}

const DIRECT_STATE = {
  ok: 'ok',
  unreachable: 'warning',
  encryption_ends_before: 'problem',
  other_host: 'problem',
  // Chargers refuse a wildcard unless they are told otherwise (AllowCSMSTLSWildcards).
  wildcard: 'warning',
} as const;

/** Pure: every fact comes in. A check that depends on one that failed is left out. */
export function readinessChecks(
  facts: ReadinessFacts,
  now: Date,
): { ready: boolean; checks: ReadinessCheck[] } {
  const { processes, tlsUrl, authority } = facts;
  const checks: ReadinessCheck[] = [];
  const add = (
    check: ReadinessCheck['check'],
    state: ReadinessCheck['state'],
    reason: Reason | null = null,
    detail: string | null = null,
  ): void => void checks.push({ check, state, reason, detail });
  const names = (list: ReadinessFacts['processes']): string =>
    list.map((p) => p.instanceId).join(', ');

  const withoutTls = processes.filter((p) => p.config?.tlsEnabled !== true);
  if (processes.length === 0) add('tls', 'problem', 'no_server');
  else if (withoutTls.length > 0) add('tls', 'problem', 'no_tls', names(withoutTls));
  else add('tls', 'ok');

  if (tlsUrl == null) add('address', 'problem', 'no_address');
  else if (!tlsUrl.startsWith('wss://')) add('address', 'problem', 'not_encrypted', tlsUrl);
  else {
    add('address', 'ok', null, tlsUrl);
    if (withoutTls.length < processes.length) {
      const found = whereAddressLeads(processes, tlsUrl, facts.probe);
      add('direct', DIRECT_STATE[found], found === 'ok' ? null : found, tlsUrl);
    }
  }

  if (withoutTls.length < processes.length) {
    if (!facts.serverRoot.agreed) add('server_root', 'waiting', 'roots_differ');
    else if (facts.serverRoot.pem == null) add('server_root', 'problem', 'root_unknown');
    else add('server_root', 'ok');
  }

  if (authority == null) add('authority', 'problem', 'no_authority');
  else if (authority.validTo <= now) add('authority', 'problem', 'authority_ended');
  else if (!authority.keyReadable) add('authority', 'problem', 'key_unreadable');
  else {
    add('authority', 'ok');
    const { fingerprint } = authority;
    const behind = processes.filter((p) => !everyOcppProcessTrusts([p as never], fingerprint));
    if (behind.length > 0) add('trust', 'waiting', 'not_trusted_yet', names(behind));
    else if (processes.length > 0) add('trust', 'ok');
  }
  return {
    ready: checks.every((c) => c.state === 'ok' || c.state === 'warning'),
    checks,
  };
}

async function readServerRoot(
  fleet: Awaited<ReturnType<typeof getOcppFleetHealth>>,
): Promise<ReturnType<typeof serverRoot>> {
  const [uploaded] = await client<{ value: unknown }[]>`
    SELECT value FROM settings WHERE key = ${LC_CSMS_ROOT_CA_SETTING_KEY}
  `;
  return serverRoot(fleet.instances, typeof uploaded?.value === 'string' ? uploaded.value : '');
}

/**
 * The fingerprint of the root of the server certificate of now (null when unknown or two at once),
 * and the web address of the chargers.
 */
export async function serversNow(): Promise<{ root: string | null; address: string | null }> {
  const fleet = await getOcppFleetHealth(client);
  return {
    root: rootFingerprint((await readServerRoot(fleet)).pem),
    address: stationTlsUrl(fleet),
  };
}

/** Whether chargers can get certificates now, and what is missing. */
export async function chargerCertificateReadiness(): Promise<
  ReturnType<typeof readinessChecks> & { signsByHand: boolean }
> {
  const [fleet, stored] = await Promise.all([
    getOcppFleetHealth(client),
    readSigningAuthority(client),
  ]);
  const tlsUrl = stationTlsUrl(fleet);
  const checked = readinessChecks(
    {
      processes: fleet.instances,
      tlsUrl,
      probe: await probeChargerAddress(tlsUrl),
      serverRoot: await readServerRoot(fleet),
      authority:
        stored == null
          ? null
          : {
              fingerprint: stored.fingerprint,
              validTo: stored.validTo,
              // Without a private key an operator signs by hand.
              keyReadable: stored.privateKeyEnc == null || canRead(stored.privateKeyEnc),
            },
    },
    new Date(),
  );
  return { ...checked, signsByHand: stored != null && stored.privateKeyEnc == null };
}

function canRead(privateKeyEnc: string): boolean {
  try {
    return decryptSettingOrNull(privateKeyEnc, config.SETTINGS_ENCRYPTION_KEY) != null;
  } catch {
    // fail-open: shown as a private key that cannot be read
    return false;
  }
}
