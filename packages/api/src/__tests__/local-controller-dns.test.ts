// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  getOcppFleetHealth: () =>
    Promise.resolve({
      instances: [
        { config: { servedHosts: ['ocpp-tls.chargers.example'] } },
        { config: { servedHosts: ['ocpp-tls.chargers.example', 'ocpp.chargers.example'] } },
        { config: null },
      ],
    }),
}));

import {
  allServedHosts,
  controllerDnsNameProblem,
  controllerDnsSuffixProblem,
  csmsServedHosts,
  memberUrlProblem,
} from '../lib/local-controller-dns.js';

const SERVED = ['csms.example.com', 'portal.example.com', 'ocpp.example.com'];

describe('controllerDnsNameProblem', () => {
  it('accepts a name under a registrable domain', () => {
    expect(controllerDnsNameProblem('lc01.site.example.com', SERVED)).toBeNull();
    expect(controllerDnsNameProblem('lc01.site.local', SERVED)).toBeNull();
    expect(controllerDnsNameProblem('lc01.example.github.io', SERVED)).toBeNull();
  });

  it('refuses an IP literal', () => {
    expect(controllerDnsNameProblem('10.0.0.1', SERVED)).toMatch(/IP address/);
    expect(controllerDnsNameProblem('lc.10', SERVED)).toMatch(/IP address/);
  });

  it('refuses a public suffix alone, ICANN and private', () => {
    expect(controllerDnsNameProblem('co.uk', SERVED)).toMatch(/public suffix/);
    expect(controllerDnsNameProblem('github.io', SERVED)).toMatch(/public suffix/);
    expect(controllerDnsNameProblem('com', SERVED)).toMatch(/public suffix/);
  });

  it('refuses every host the CSMS serves, in any case', () => {
    for (const host of SERVED) {
      expect(controllerDnsNameProblem(host, SERVED)).toMatch(/host the CSMS serves/);
    }
    expect(controllerDnsNameProblem('CSMS.example.com', SERVED)).toMatch(/host the CSMS serves/);
    expect(controllerDnsNameProblem('lc1.chargers.example', ['*.chargers.example'])).toMatch(
      /host the CSMS serves/,
    );
  });
});

describe('controllerDnsSuffixProblem', () => {
  it('accepts a domain that covers no CSMS host', () => {
    expect(controllerDnsSuffixProblem('lc.example.com', SERVED)).toBeNull();
  });

  it('refuses an IP, a public suffix and a domain that covers a CSMS host', () => {
    expect(controllerDnsSuffixProblem('10.0.0.1', SERVED)).toMatch(/IP address/);
    expect(controllerDnsSuffixProblem('co.uk', SERVED)).toMatch(/public suffix/);
    expect(controllerDnsSuffixProblem('example.com', SERVED)).toMatch(/host the CSMS serves/);
    expect(controllerDnsSuffixProblem('csms.example.com', SERVED)).toMatch(/host the CSMS serves/);
  });
});

describe('servedHostsOf (CSMS review I2)', () => {
  it('lists the hosts of the set URLs, the OCPI base URL included', async () => {
    const { servedHostsOf, servedHostsFromEnv } = await import('@evtivity/lib/local-controller');
    expect(servedHostsOf(['https://CSMS.example.com', undefined, '', 'not a url'])).toEqual([
      'csms.example.com',
    ]);
    expect(
      servedHostsFromEnv({
        OCPI_BASE_URL: 'https://ocpi.example.com/ocpi',
        CSMS_URL: 'https://csms.example.com',
      }),
    ).toEqual(['csms.example.com', 'ocpi.example.com']);
  });

  it('cuts one trailing dot, so the name and suffix checks still match (PL-I2)', async () => {
    const { servedHostsOf } = await import('@evtivity/lib/local-controller');
    expect(servedHostsOf(['https://csms.example.com./'])).toEqual(['csms.example.com']);
    expect(
      controllerDnsSuffixProblem('example.com', servedHostsOf(['https://csms.example.com./'])),
    ).not.toBeNull();
  });
});

describe('allServedHosts', () => {
  it('holds the names the running OCPP processes report beside the configured ones', async () => {
    const hosts = await allServedHosts();
    expect(hosts).toEqual(
      expect.arrayContaining([
        ...csmsServedHosts(),
        'ocpp-tls.chargers.example',
        'ocpp.chargers.example',
      ]),
    );
    expect(new Set(hosts).size).toBe(hosts.length);
    expect(controllerDnsNameProblem('ocpp-tls.chargers.example', hosts)).toMatch(/host the CSMS/);
    expect(controllerDnsSuffixProblem('chargers.example', hosts)).toMatch(/host the CSMS/);
  });
});

describe('memberUrlProblem (CSMS review L1)', () => {
  const DNS = 'lc01.site.example';
  it('accepts wss:// on the DNS name and TLS port, in any case', () => {
    expect(memberUrlProblem('wss://lc01.site.example:8443/ocpp', DNS, 8443)).toBeNull();
    expect(memberUrlProblem('wss://LC01.site.example/ocpp', DNS, 443)).toBeNull();
    expect(memberUrlProblem('wss://lc01.site.example:8443/ocpp', DNS, null)).toBeNull();
  });

  it('refuses another scheme, host or port, credentials and a non-URL', () => {
    expect(memberUrlProblem('ws://lc01.site.example:8443/ocpp', DNS, 8443)).toMatch(/wss/);
    expect(memberUrlProblem('wss://other.example:8443/ocpp', DNS, 8443)).toMatch(/DNS name/);
    expect(memberUrlProblem('wss://lc01.site.example:9443/ocpp', DNS, 8443)).toMatch(/TLS port/);
    expect(memberUrlProblem('wss://lc01.site.example/ocpp', DNS, 8443)).toMatch(/TLS port/);
    expect(memberUrlProblem('wss://u:p@lc01.site.example:8443/ocpp', DNS, 8443)).toMatch(
      /credentials/,
    );
    expect(memberUrlProblem('not a url', DNS, 8443)).toMatch(/not a URL/);
  });
});
