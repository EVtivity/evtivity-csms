// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the setup of charger certificates still needs.

import { describe, expect, it } from 'vitest';
import { readinessChecks, type ReadinessFacts } from '../services/charger-certificate-readiness.js';

const SERVER = 'AA:BB';
const AUTHORITY = 'CC:DD';

const process_ = (instanceId: string, change: Record<string, unknown> = {}) => ({
  instanceId,
  config: {
    tlsEnabled: true,
    trustedAuthorities: [AUTHORITY],
    serverCertificate: { fingerprint: SERVER, root: null },
    ...change,
  },
});

const READY: ReadinessFacts = {
  processes: [process_('ocpp-1'), process_('ocpp-2')],
  tlsUrl: 'wss://ocpp.example.com:8443',
  probe: { fingerprint: SERVER, names: ['ocpp.example.com'] },
  serverRoot: { agreed: true, pem: 'root' },
  authority: { fingerprint: AUTHORITY, validTo: new Date('2036-01-01'), keyReadable: true },
};
const NOW = new Date('2026-12-24');
const states = (change: Partial<ReadinessFacts> = {}) => {
  const { ready, checks } = readinessChecks({ ...READY, ...change }, NOW);
  return {
    ready,
    ...Object.fromEntries(checks.map((c) => [c.check, c.reason == null ? c.state : c.reason])),
  };
};

describe('the readiness of charger certificates', () => {
  it('is ready when every check is', () => {
    expect(states()).toEqual({
      ready: true,
      tls: 'ok',
      address: 'ok',
      direct: 'ok',
      server_root: 'ok',
      authority: 'ok',
      trust: 'ok',
    });
  });

  it('says that no OCPP server runs, and names a process without encrypted connections', () => {
    expect(states({ processes: [] })).toMatchObject({ ready: false, tls: 'no_server' });
    const { checks } = readinessChecks(
      { ...READY, processes: [process_('ocpp-1'), process_('ocpp-2', { tlsEnabled: false })] },
      NOW,
    );
    expect(checks[0]).toEqual({
      check: 'tls',
      state: 'problem',
      reason: 'no_tls',
      detail: 'ocpp-2',
    });
  });

  it('asks for the web address before it can look at it', () => {
    expect(states({ tlsUrl: null, probe: null })).toMatchObject({
      ready: false,
      address: 'no_address',
    });
    expect(states({ tlsUrl: null, probe: null })).not.toHaveProperty('direct');
    expect(states({ tlsUrl: 'ws://ocpp.example.com', probe: null })).toMatchObject({
      address: 'not_encrypted',
    });
  });

  it('says that something in between ends the encryption', () => {
    expect(states({ probe: { fingerprint: 'EE:FF', names: ['ocpp.example.com'] } })).toMatchObject({
      ready: false,
      direct: 'encryption_ends_before',
    });
  });

  it('only warns when the web address cannot be reached from inside', () => {
    expect(states({ probe: 'unreachable' })).toMatchObject({ ready: true, direct: 'unreachable' });
  });

  it('checks the host on the certificate: chargers refuse another one and wildcards', () => {
    expect(states({ probe: { fingerprint: SERVER, names: ['other.example'] } })).toMatchObject({
      ready: false,
      direct: 'other_host',
    });
    expect(states({ probe: { fingerprint: SERVER, names: ['*.example.com'] } })).toMatchObject({
      ready: true,
      direct: 'wildcard',
    });
  });

  it('says that the root of the server certificate is unknown or changing', () => {
    expect(states({ serverRoot: { agreed: true, pem: null } })).toMatchObject({
      ready: false,
      server_root: 'root_unknown',
    });
    expect(states({ serverRoot: { agreed: false, pem: null } })).toMatchObject({
      ready: false,
      server_root: 'roots_differ',
    });
  });

  it('needs an authority that is valid and whose private key can be read', () => {
    expect(states({ authority: null })).toMatchObject({ ready: false, authority: 'no_authority' });
    expect(states({ authority: null })).not.toHaveProperty('trust');
    const authority = { fingerprint: AUTHORITY, validTo: NOW, keyReadable: true };
    expect(states({ authority })).toMatchObject({ ready: false, authority: 'authority_ended' });
    expect(states({ authority: { ...READY.authority!, keyReadable: false } })).toMatchObject({
      ready: false,
      authority: 'key_unreadable',
    });
  });

  it('names the processes that do not trust the authority yet', () => {
    const { ready, checks } = readinessChecks(
      { ...READY, processes: [process_('ocpp-1'), process_('ocpp-2', { trustedAuthorities: [] })] },
      NOW,
    );
    expect(ready).toBe(false);
    expect(checks.at(-1)).toEqual({
      check: 'trust',
      state: 'waiting',
      reason: 'not_trusted_yet',
      detail: 'ocpp-2',
    });
  });
});
