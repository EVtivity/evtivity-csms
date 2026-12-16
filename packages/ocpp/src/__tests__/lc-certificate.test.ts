// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import 'reflect-metadata';
import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as x509 from '@peculiar/x509';
import {
  isLcCertificateRequest,
  lcCsrProblem,
  lcSignedChainProblem,
} from '../services/pki/lc-certificate.js';
import { certificateSignedType } from '../server/command-listener.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const DAY = 24 * 60 * 60 * 1000;
const CUSTOM = {
  vendorId: 'org.openchargealliance.othercertificate',
  otherCertificateType: 'LCCertificate',
};

async function keys(): Promise<CryptoKeyPair> {
  return webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
}

function san(names: { type: 'dns' | 'ip'; value: string }[]): x509.Extension {
  return new x509.SubjectAlternativeNameExtension(names);
}

async function csrFor(
  key: CryptoKeyPair,
  names: { type: 'dns' | 'ip'; value: string }[] | null,
): Promise<string> {
  const csr = await x509.Pkcs10CertificateRequestGenerator.create({
    name: 'CN=LC01',
    keys: key,
    signingAlgorithm: ALG,
    extensions: names == null ? [] : [san(names)],
  });
  return csr.toString('pem');
}

interface CertOptions {
  key: CryptoKeyPair;
  names: { type: 'dns' | 'ip'; value: string }[];
  days?: number;
  ca?: boolean;
}

async function signedLeaf(o: CertOptions): Promise<string> {
  const caKeys = await keys();
  const now = Date.now();
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: '01',
    subject: 'CN=LC01',
    issuer: 'CN=Operator CA',
    notBefore: new Date(now),
    notAfter: new Date(now + (o.days ?? 90) * DAY),
    signingAlgorithm: ALG,
    publicKey: o.key.publicKey,
    signingKey: caKeys.privateKey,
    extensions: [san(o.names), new x509.BasicConstraintsExtension(o.ca === true, undefined, true)],
  });
  return cert.toString('pem');
}

describe('LCCertificate request detection', () => {
  it('needs the customData and no certificateType ([LC-WP] 3.4)', () => {
    expect(isLcCertificateRequest({ customData: CUSTOM })).toBe(true);
    expect(
      isLcCertificateRequest({ customData: CUSTOM, certificateType: 'ChargingStationCertificate' }),
    ).toBe(false);
    expect(isLcCertificateRequest({ customData: { ...CUSTOM, otherCertificateType: 'X' } })).toBe(
      false,
    );
    expect(isLcCertificateRequest({})).toBe(false);
  });

  it('names the installed certificate LCCertificate, never a station certificate', () => {
    expect(certificateSignedType({ certificateChain: 'x', customData: CUSTOM })).toBe(
      'LCCertificate',
    );
    expect(certificateSignedType({ certificateChain: 'x' })).toBe('ChargingStationCertificate');
    expect(certificateSignedType({ certificateType: 'V2GCertificate' })).toBe('V2GCertificate');
  });
});

describe('LCCertificate CSR check (LC.019)', () => {
  it('accepts exactly the registered DNS name', async () => {
    const csr = await csrFor(await keys(), [{ type: 'dns', value: 'lc01.site.example' }]);
    expect(lcCsrProblem(csr, 'lc01.site.example')).toBeNull();
    expect(lcCsrProblem(csr, 'LC01.site.example')).toBeNull();
  });

  it('refuses another name, a second name, an IP name, a wildcard and no name', async () => {
    const key = await keys();
    expect(
      lcCsrProblem(
        await csrFor(key, [{ type: 'dns', value: 'other.site.example' }]),
        'lc01.site.example',
      ),
    ).toMatch(/not the DNS name/);
    expect(
      lcCsrProblem(
        await csrFor(key, [
          { type: 'dns', value: 'lc01.site.example' },
          { type: 'dns', value: 'other.site.example' },
        ]),
        'lc01.site.example',
      ),
    ).toMatch(/exactly one/);
    expect(
      lcCsrProblem(
        await csrFor(key, [
          { type: 'dns', value: 'lc01.site.example' },
          { type: 'ip', value: '10.0.0.1' },
        ]),
        'lc01.site.example',
      ),
    ).toMatch(/exactly one/);
    expect(
      lcCsrProblem(
        await csrFor(key, [{ type: 'dns', value: '*.site.example' }]),
        'lc01.site.example',
      ),
    ).toMatch(/not the DNS name/);
    expect(lcCsrProblem(await csrFor(key, null), 'lc01.site.example')).toMatch(/exactly one/);
    expect(lcCsrProblem('not a csr', 'lc01.site.example')).toMatch(/does not parse/);
  });
});

describe('signed LCCertificate check (8.3, D12)', () => {
  const dns = 'lc01.site.example';

  it('accepts a 90 day leaf with the CSR key and the registered name', async () => {
    const key = await keys();
    const csr = await csrFor(key, [{ type: 'dns', value: dns }]);
    const leaf = await signedLeaf({ key, names: [{ type: 'dns', value: dns }] });
    expect(lcSignedChainProblem(leaf, csr, dns)).toBeNull();
  });

  it('refuses a leaf for another key', async () => {
    const csr = await csrFor(await keys(), [{ type: 'dns', value: dns }]);
    const leaf = await signedLeaf({ key: await keys(), names: [{ type: 'dns', value: dns }] });
    expect(lcSignedChainProblem(leaf, csr, dns)).toMatch(/public key/);
  });

  it('refuses another name, a wildcard, a CA and more than 90 days', async () => {
    const key = await keys();
    const csr = await csrFor(key, [{ type: 'dns', value: dns }]);
    expect(
      lcSignedChainProblem(
        await signedLeaf({ key, names: [{ type: 'dns', value: '*.site.example' }] }),
        csr,
        dns,
      ),
    ).toMatch(/registered DNS name/);
    expect(
      lcSignedChainProblem(
        await signedLeaf({
          key,
          names: [
            { type: 'dns', value: dns },
            { type: 'dns', value: 'other.site.example' },
          ],
        }),
        csr,
        dns,
      ),
    ).toMatch(/registered DNS name/);
    expect(
      lcSignedChainProblem(
        await signedLeaf({ key, names: [{ type: 'dns', value: dns }], ca: true }),
        csr,
        dns,
      ),
    ).toMatch(/CA certificate/);
    expect(
      lcSignedChainProblem(
        await signedLeaf({ key, names: [{ type: 'dns', value: dns }], days: 92 }),
        csr,
        dns,
      ),
    ).toMatch(/more than 90 days/);
    expect(lcSignedChainProblem('garbage', csr, dns)).toMatch(/No PEM/);
  });
});
