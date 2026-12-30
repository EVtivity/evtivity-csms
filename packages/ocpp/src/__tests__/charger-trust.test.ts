// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import 'reflect-metadata';
import { X509Certificate, webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildTrustedAuthorities,
  certificateFingerprints,
  describeServerCertificate,
  serverCertificateHosts,
} from '../server/charger-trust.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;

interface Made {
  pem: string;
  name: string;
  keys: CryptoKeyPair;
}

async function make(
  name: string,
  issuer?: Made,
  alternativeNames: x509.JsonGeneralNames = [],
): Promise<Made> {
  const keys = (await webcrypto.subtle.generateKey(EC, true, ['sign', 'verify'])) as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: '0a',
    subject: name,
    issuer: issuer?.name ?? name,
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 3_600_000),
    signingAlgorithm: EC,
    publicKey: keys.publicKey,
    signingKey: (issuer?.keys ?? keys).privateKey,
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      ...(alternativeNames.length > 0
        ? [new x509.SubjectAlternativeNameExtension(alternativeNames)]
        : []),
    ],
  });
  return { pem: cert.toString('pem'), name, keys };
}

/** The PEM as node:crypto writes it. */
const asNode = (made: Made) => new X509Certificate(made.pem).toString();
const fingerprint = (made: Made) => new X509Certificate(made.pem).fingerprint256;

let root: Made;
let sub: Made;
let leaf: Made;
let other: Made;

beforeAll(async () => {
  root = await make('CN=Root');
  sub = await make('CN=Sub', root);
  leaf = await make('CN=csms.example.com', sub);
  // The same name as the real issuer, another key.
  other = await make('CN=Sub');
});

describe('buildTrustedAuthorities', () => {
  it('is null when nothing is trusted, never an empty list', () => {
    expect(buildTrustedAuthorities(undefined, [])).toBeNull();
    expect(buildTrustedAuthorities('', [])).toBeNull();
    expect(buildTrustedAuthorities(' \n', [])).toBeNull();
    expect(buildTrustedAuthorities(undefined, ['not a certificate'])).toBeNull();
  });

  it('holds OCPP_TLS_CA alone, the stored authorities alone, and both', () => {
    const env = `${root.pem}\n${other.pem}\n`;
    expect(buildTrustedAuthorities(env, [])).toEqual([env]);
    expect(buildTrustedAuthorities(undefined, [sub.pem])).toEqual([sub.pem]);
    expect(buildTrustedAuthorities(env, [sub.pem])).toEqual([env, sub.pem]);
  });

  it('leaves out a stored certificate that does not parse and keeps the others', () => {
    expect(buildTrustedAuthorities(undefined, ['broken', sub.pem])).toEqual([sub.pem]);
  });

  it('names every certificate it trusts by its fingerprint, once', () => {
    const trusted = buildTrustedAuthorities(`${root.pem}\n${other.pem}`, [root.pem, sub.pem]);
    expect(certificateFingerprints(trusted)).toEqual([root, other, sub].map(fingerprint).sort());
    expect(certificateFingerprints(null)).toEqual([]);
  });
});

describe('describeServerCertificate', () => {
  it('finds the root in the certificate file, in OCPP_TLS_CA and in the public web roots', () => {
    const chain = `${leaf.pem}\n${sub.pem}\n`;
    const found = { fingerprint: fingerprint(leaf), root: asNode(root) };
    expect(describeServerCertificate(chain + root.pem, undefined, [])).toEqual(found);
    expect(describeServerCertificate(chain, root.pem, [])).toEqual(found);
    expect(describeServerCertificate(chain, undefined, [other.pem, root.pem])).toEqual(found);
  });

  it('has no root when the chain does not reach one', () => {
    expect(describeServerCertificate(leaf.pem, root.pem, [other.pem])).toEqual({
      fingerprint: fingerprint(leaf),
      root: null,
    });
  });

  it('takes a self-signed server certificate as its own root', () => {
    expect(describeServerCertificate(root.pem, undefined, [])).toEqual({
      fingerprint: fingerprint(root),
      root: asNode(root),
    });
  });

  it('is null for a file without a certificate', () => {
    expect(describeServerCertificate('no certificate', undefined, [])).toBeNull();
  });
});

describe('serverCertificateHosts', () => {
  it('names the common name and every alternative name of the first certificate', async () => {
    const server = await make('CN=OCPP-Main', root, [
      { type: 'dns', value: 'ocpp.example.com' },
      { type: 'dns', value: '*.Example.com' },
      { type: 'ip', value: '192.0.2.7' },
    ]);
    expect(serverCertificateHosts(`${server.pem}\n${sub.pem}`)).toEqual([
      'ocpp-main',
      'ocpp.example.com',
      '*.example.com',
      '192.0.2.7',
    ]);
  });

  it('is empty for a file without a certificate', () => {
    expect(serverCertificateHosts('no certificate')).toEqual([]);
  });
});
