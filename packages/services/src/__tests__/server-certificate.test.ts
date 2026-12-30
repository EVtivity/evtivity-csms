// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The certificate of the server that comes with the next root: chargers accept it, or the page does
// not say that the change is safe.

import 'reflect-metadata';
import { webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { beforeAll, describe, expect, it } from 'vitest';
import { certificatesIn, serverCertificateProblem } from '../server-certificate.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);
const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const NOW = new Date('2026-12-25T12:00:00Z');
const DAY = 86_400_000;
const URL = 'wss://ocpp.example.com:443/';

interface Made {
  pem: string;
  name: string;
  keys: CryptoKeyPair;
}

let serial = 0;
async function make(
  name: string,
  by: Made | null,
  options: {
    ca?: boolean;
    names?: string[];
    ips?: string[];
    usages?: string[];
    from?: number;
    to?: number;
  } = {},
): Promise<Made> {
  const keys = (await webcrypto.subtle.generateKey(EC, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  serial += 1;
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: String(serial).padStart(2, '0'),
    subject: name,
    issuer: by?.name ?? name,
    notBefore: new Date(NOW.getTime() + (options.from ?? -1) * DAY),
    notAfter: new Date(NOW.getTime() + (options.to ?? 90) * DAY),
    signingAlgorithm: EC,
    publicKey: keys.publicKey,
    signingKey: (by?.keys ?? keys).privateKey,
    extensions: [
      new x509.BasicConstraintsExtension(options.ca === true, undefined, true),
      ...(options.names == null && options.ips == null
        ? []
        : [
            new x509.SubjectAlternativeNameExtension([
              ...(options.names ?? []).map((value) => ({ type: 'dns' as const, value })),
              ...(options.ips ?? []).map((value) => ({ type: 'ip' as const, value })),
            ]),
          ]),
      ...(options.usages == null ? [] : [new x509.ExtendedKeyUsageExtension(options.usages)]),
    ],
  });
  return { pem: `${cert.toString('pem')}\n`, name, keys };
}

let root: Made;
let between: Made;
let leaf: Made;
beforeAll(async () => {
  root = await make('CN=Next Root', null, { ca: true });
  between = await make('CN=Between', root, { ca: true });
  leaf = await make('CN=server', between, { names: ['ocpp.example.com'] });
});

const problem = (pem: string, url: string | null = URL) =>
  serverCertificateProblem(pem, root.pem, url, NOW);

describe('serverCertificateProblem', () => {
  it('accepts one that leads to the root and names the host', async () => {
    expect(problem(leaf.pem + between.pem)).toBeNull();
    expect(problem(leaf.pem + between.pem + root.pem)).toBeNull();
  });

  it('goes by the alternative names alone, never by the common name', async () => {
    const only = await make('CN=ocpp.example.com', root);
    expect(problem(only.pem)).toBe('other_host');
    const other = await make('CN=ocpp.example.com', root, { names: ['csms.example.com'] });
    expect(problem(other.pem)).toBe('other_host');
  });

  it('compares names without upper and lower case, and IP addresses as such', async () => {
    const upper = await make('CN=server', root, { names: ['OCPP.Example.com'] });
    expect(problem(upper.pem, 'wss://Ocpp.example.COM/')).toBeNull();
    const ip = await make('CN=server', root, { ips: ['192.0.2.7', '2001:db8::7'] });
    expect(problem(ip.pem, 'wss://192.0.2.7:8443')).toBeNull();
    expect(problem(ip.pem, 'wss://[2001:DB8:0::7]:8443')).toBeNull();
    expect(problem(ip.pem, 'wss://192.0.2.8')).toBe('other_host');
    expect(problem(ip.pem)).toBe('other_host');
    // The text of an address as a name is none.
    const text = await make('CN=192.0.2.7', root, { names: ['192.0.2.7'] });
    expect(problem(text.pem, 'wss://192.0.2.7')).toBe('other_host');
  });

  it('is for servers when it says what it is for, and so are those above it', async () => {
    const [server, client] = ['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2'];
    const names = ['ocpp.example.com'];
    const both = await make('CN=server', root, { names, usages: [client, server] });
    expect(problem(both.pem)).toBeNull();
    const clients = await make('CN=server', root, { names, usages: [client] });
    expect(problem(clients.pem)).toBe('not_for_servers');
    const ca = await make('CN=Clients', root, { ca: true, usages: [client] });
    const under = await make('CN=server', ca, { names });
    expect(problem(under.pem + ca.pem)).toBe('other_root');
  });

  it('refuses one without the certificates between it and the root', () => {
    // Chargers get only what the server shows.
    expect(problem(leaf.pem)).toBe('other_root');
  });

  it('refuses one of another root with the same name', async () => {
    const twin = await make('CN=Next Root', null, { ca: true });
    const other = await make('CN=server', twin, { names: ['ocpp.example.com'] });
    expect(problem(other.pem + twin.pem)).toBe('other_root');
  });

  it('refuses one above which a certificate has ended or signs nothing', async () => {
    const old = await make('CN=Old', root, { ca: true, from: -9, to: -1 });
    const byOld = await make('CN=server', old, { names: ['ocpp.example.com'] });
    expect(problem(byOld.pem + old.pem)).toBe('other_root');
    const noCa = await make('CN=No CA', root);
    const byNoCa = await make('CN=server', noCa, { names: ['ocpp.example.com'] });
    expect(problem(byNoCa.pem + noCa.pem)).toBe('other_root');
  });

  it.each([
    ['not_valid_yet', { from: 1 }],
    ['ended', { from: -9, to: -1 }],
    ['not_a_server', { ca: true }],
    ['other_host', { names: ['csms.example.com'] }],
    ['wildcard', { names: ['*.example.com'] }],
    ['other_host', { names: ['*.other.com'] }],
  ] as const)('says %s', async (expected, options) => {
    const names = 'names' in options ? [...options.names] : ['ocpp.example.com'];
    const made = await make('CN=server', root, { ...options, names });
    expect(problem(made.pem)).toBe(expected);
  });

  it('says that nobody can compare the host, and what it cannot read', () => {
    expect(problem(leaf.pem + between.pem, null)).toBe('no_address');
    expect(problem('hello')).toBe('unreadable');
    expect(problem(leaf.pem.repeat(11))).toBe('unreadable');
    const broken = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
    expect(problem(broken)).toBe('unreadable');
  });
});

describe('certificatesIn', () => {
  it('leaves out everything else, a private key first of all', () => {
    const label = ['PRIVATE', 'KEY'].join(' ');
    const pasted = `${leaf.pem}-----BEGIN ${label}-----\nMIIB\n-----END ${label}-----\n${between.pem}`;
    const kept = certificatesIn(pasted);
    expect(kept).not.toContain('PRIVATE');
    expect(kept?.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
    expect(problem(kept ?? '')).toBeNull();
    expect(certificatesIn('nothing')).toBeNull();
  });
});
