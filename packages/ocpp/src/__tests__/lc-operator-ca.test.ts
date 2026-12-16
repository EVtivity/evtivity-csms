// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import 'reflect-metadata';
import crypto, { webcrypto } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AsnConvert } from '@peculiar/asn1-schema';
import { GeneralName, GeneralSubtree, GeneralSubtrees, NameConstraints } from '@peculiar/asn1-x509';
import * as x509 from '@peculiar/x509';

vi.mock('@evtivity/database', () => ({ client: vi.fn() }));

import {
  checkUploadedLcOperatorCa,
  describeLcOperatorCa,
  generateLcOperatorCa,
  isUnderDnsSuffix,
  lcDnsSuffixProblem,
  lcOperatorCaBundleProblem,
  parseLcOperatorCa,
  signLcCsrWithOperatorCa,
} from '../services/pki/lc-operator-ca.js';
import { lcSignedChainProblem } from '../services/pki/lc-certificate.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const DNS = 'lc01.site.example';
const SUFFIX = 'site.example';
const upload = (cert: string, key: string) => checkUploadedLcOperatorCa(cert, key, SUFFIX);
const DAY = 24 * 60 * 60 * 1000;
const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;

async function ecKeys(): Promise<CryptoKeyPair> {
  return webcrypto.subtle.generateKey(EC, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
}

async function csrFor(
  names: { type: 'dns' | 'ip'; value: string }[],
  key?: CryptoKeyPair,
): Promise<string> {
  const keys = key ?? (await ecKeys());
  const csr = await x509.Pkcs10CertificateRequestGenerator.create({
    name: 'CN=LC01',
    keys,
    signingAlgorithm: EC,
    extensions: [new x509.SubjectAlternativeNameExtension(names)],
  });
  return csr.toString('pem');
}

async function pkcs8(key: CryptoKey): Promise<string> {
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', key));
  return crypto
    .createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    .export({ format: 'pem', type: 'pkcs8' });
}

interface CaOptions {
  ca?: boolean;
  usage?: x509.KeyUsageFlags;
  days?: number;
  keys?: CryptoKeyPair;
  /** Permitted DNS subtrees of the Name Constraints; null leaves the extension out. */
  permitted?: string[] | null;
  /** Whether the Name Constraints extension is critical (default true). */
  critical?: boolean;
}

/** A Name Constraints extension permitting the given DNS subtrees. */
function nameConstraints(permitted: string[], critical = true): x509.Extension {
  const value = new NameConstraints({
    permittedSubtrees: new GeneralSubtrees(
      permitted.map((dns) => new GeneralSubtree({ base: new GeneralName({ dNSName: dns }) })),
    ),
  });
  return new x509.Extension('2.5.29.30', critical, AsnConvert.serialize(value));
}

async function selfSigned(o: CaOptions = {}): Promise<{ cert: string; key: string }> {
  const keys = o.keys ?? (await ecKeys());
  const now = Date.now();
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '0a',
    name: 'CN=Operator CA',
    notBefore: new Date(now - 60_000),
    notAfter: new Date(now + (o.days ?? 3650) * DAY),
    signingAlgorithm: EC,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(o.ca ?? true, undefined, true),
      new x509.KeyUsagesExtension(o.usage ?? x509.KeyUsageFlags.keyCertSign, true),
      ...(o.permitted === null ? [] : [nameConstraints(o.permitted ?? [SUFFIX], o.critical)]),
    ],
  });
  return { cert: cert.toString('pem'), key: await pkcs8(keys.privateKey) };
}

describe('generateLcOperatorCa', () => {
  it('creates a self-signed ECDSA P-256 CA with keyCertSign, valid for 10 years', async () => {
    const ca = await generateLcOperatorCa(SUFFIX, new Date('2026-12-15T00:00:00Z'));
    const cert = new x509.X509Certificate(ca.certificate);
    expect(ca.source).toBe('generated');
    expect(cert.getExtension(x509.BasicConstraintsExtension)?.ca).toBe(true);
    const usage = cert.getExtension(x509.KeyUsagesExtension)?.usages ?? 0;
    expect(usage & x509.KeyUsageFlags.keyCertSign).not.toBe(0);
    expect(cert.publicKey.algorithm).toMatchObject({ name: 'ECDSA', namedCurve: 'P-256' });
    expect(cert.notAfter.toISOString()).toBe('2036-12-14T23:59:00.000Z');
    expect(await cert.isSelfSigned()).toBe(true);
    expect(
      new crypto.X509Certificate(ca.certificate).checkPrivateKey(
        crypto.createPrivateKey(ca.privateKey),
      ),
    ).toBe(true);
  });

  it('passes its own upload check', async () => {
    const ca = await generateLcOperatorCa(SUFFIX);
    expect(upload(ca.certificate, ca.privateKey)).toHaveProperty('ca');
  });
});

describe('checkUploadedLcOperatorCa', () => {
  it('accepts a CA with keyCertSign and its key', async () => {
    const { cert, key } = await selfSigned();
    const result = upload(cert, key);
    expect('ca' in result && result.ca.source).toBe('uploaded');
  });

  it('refuses a certificate that is not a CA', async () => {
    const { cert, key } = await selfSigned({ ca: false });
    expect(upload(cert, key)).toEqual({
      problem: 'The certificate is not a CA certificate',
    });
  });

  it('refuses a CA without keyCertSign', async () => {
    const { cert, key } = await selfSigned({ usage: x509.KeyUsageFlags.digitalSignature });
    expect(upload(cert, key)).toEqual({
      problem: 'The certificate has no keyCertSign key usage',
    });
  });

  it('refuses a CA that expires within 90 days', async () => {
    const { cert, key } = await selfSigned({ days: 60 });
    expect(upload(cert, key)).toEqual({
      problem: 'The certificate expires within 90 days',
    });
  });

  it('refuses a key of another certificate, never quoting it', async () => {
    const { cert } = await selfSigned();
    const other = await selfSigned();
    const result = upload(cert, other.key);
    expect(result).toEqual({ problem: 'The private key does not belong to the certificate' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE KEY');
  });

  it('refuses an encrypted key, garbage and two certificates', async () => {
    const keys = await ecKeys();
    const { cert } = await selfSigned({ keys });
    const encrypted = crypto
      .createPrivateKey(await pkcs8(keys.privateKey))
      .export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'secret' });
    expect(upload(cert, encrypted)).toEqual({
      problem: 'The private key does not parse (an encrypted key is not supported)',
    });
    expect(upload('not a pem', 'x')).toEqual({
      problem: 'Provide exactly one PEM certificate',
    });
    expect(upload(`${cert}\n${cert}`, await pkcs8(keys.privateKey))).toEqual({
      problem: 'Provide exactly one PEM certificate',
    });
  });

  it('refuses a CA without critical Name Constraints on exactly the suffix (AZ-L3)', async () => {
    const missing = await selfSigned({ permitted: null });
    expect(upload(missing.cert, missing.key)).toEqual({
      problem: `The CA certificate must carry a critical Name Constraints extension permitting only ${SUFFIX}`,
    });
    const notCritical = await selfSigned({ critical: false });
    expect(upload(notCritical.cert, notCritical.key)).toHaveProperty('problem');
    const wider = await selfSigned({ permitted: ['example'] });
    expect(upload(wider.cert, wider.key)).toEqual({
      problem: `The Name Constraints of the CA certificate must permit only DNS names under ${SUFFIX}`,
    });
    const extra = await selfSigned({ permitted: [SUFFIX, 'csms.example.com'] });
    expect(upload(extra.cert, extra.key)).toHaveProperty('problem');
    const leadingDot = await selfSigned({ permitted: [`.${SUFFIX}`] });
    expect(upload(leadingDot.cert, leadingDot.key)).toHaveProperty('ca');
  });

  it('refuses an RSA key under 2048 bits', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    const { cert } = await selfSigned();
    expect(upload(cert, privateKey.export({ format: 'pem', type: 'pkcs8' }))).toEqual({
      problem: 'The private key must be ECDSA P-256, P-384, P-521 or RSA of 2048 bits',
    });
  });
});

describe('parseLcOperatorCa and describeLcOperatorCa', () => {
  it('round-trips the stored bundle and describes it without the key', async () => {
    const ca = await generateLcOperatorCa(SUFFIX);
    expect(parseLcOperatorCa(JSON.stringify(ca))).toEqual(ca);
    expect(parseLcOperatorCa('{"version":2}')).toBeNull();
    expect(parseLcOperatorCa('not json')).toBeNull();
    const info = describeLcOperatorCa(ca);
    expect(JSON.stringify(info)).not.toContain('PRIVATE KEY');
    expect(info.certificate).toBe(ca.certificate);
  });
});

describe('signLcCsrWithOperatorCa', () => {
  it('signs a valid CSR as a 90-day server certificate for exactly the DNS name', async () => {
    const ca = await generateLcOperatorCa(SUFFIX);
    const csr = await csrFor([{ type: 'dns', value: DNS }]);
    const chain = await signLcCsrWithOperatorCa(ca, csr, DNS);
    expect(lcSignedChainProblem(chain, csr, DNS)).toBeNull();
    const [leafPem, caPem] =
      chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
    expect(caPem?.replace(/\s/g, '')).toBe(ca.certificate.replace(/\s/g, ''));
    const leaf = new x509.X509Certificate(leafPem ?? '');
    const caCert = new x509.X509Certificate(ca.certificate);
    expect(await leaf.verify({ publicKey: caCert.publicKey })).toBe(true);
    expect(leaf.issuer).toBe(caCert.subject);
    expect(leaf.getExtension(x509.BasicConstraintsExtension)?.ca).toBe(false);
    const eku = leaf.getExtension(x509.ExtendedKeyUsageExtension);
    expect(eku?.usages).toContain(x509.ExtendedKeyUsage.serverAuth);
    const san = leaf.getExtension(x509.SubjectAlternativeNameExtension);
    expect(san?.names.items.map((n) => `${n.type}:${n.value}`)).toEqual([`dns:${DNS}`]);
    const days = (leaf.notAfter.getTime() - leaf.notBefore.getTime()) / DAY;
    expect(days).toBe(90);
    expect(leaf.notBefore.getTime()).toBeLessThan(Date.now());
  });

  it('refuses at signing a DNS name that became a host the CSMS serves (CSMS review I2)', async () => {
    const ca = await generateLcOperatorCa(SUFFIX);
    const csr = await csrFor([{ type: 'dns', value: DNS }]);
    await expect(signLcCsrWithOperatorCa(ca, csr, DNS, new Date(), [DNS])).rejects.toThrow(
      /host the CSMS serves/,
    );
    await expect(
      signLcCsrWithOperatorCa(ca, csr, DNS.toUpperCase(), new Date(), [DNS]),
    ).rejects.toThrow(/host the CSMS serves/);
  });

  it('reads the served hosts of its own environment by default', async () => {
    const ca = await generateLcOperatorCa(SUFFIX);
    const csr = await csrFor([{ type: 'dns', value: DNS }]);
    const before = process.env['OCPI_BASE_URL'];
    process.env['OCPI_BASE_URL'] = `https://${DNS}/ocpi`;
    try {
      await expect(signLcCsrWithOperatorCa(ca, csr, DNS)).rejects.toThrow(/host the CSMS serves/);
    } finally {
      if (before == null) delete process.env['OCPI_BASE_URL'];
      else process.env['OCPI_BASE_URL'] = before;
    }
  });

  it('signs with an uploaded RSA CA', async () => {
    const rsa = (await webcrypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const caCert = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: '0b',
      name: 'CN=RSA CA',
      notBefore: new Date(Date.now() - 60_000),
      notAfter: new Date(Date.now() + 3650 * DAY),
      signingAlgorithm: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      keys: rsa,
      extensions: [
        new x509.BasicConstraintsExtension(true, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true),
        nameConstraints([SUFFIX]),
      ],
    });
    const checked = upload(caCert.toString('pem'), await pkcs8(rsa.privateKey));
    if (!('ca' in checked)) throw new Error(checked.problem);
    const csr = await csrFor([{ type: 'dns', value: DNS }]);
    const chain = await signLcCsrWithOperatorCa(checked.ca, csr, DNS);
    const leaf = new x509.X509Certificate(chain);
    expect(await leaf.verify({ publicKey: caCert.publicKey })).toBe(true);
  });

  it('never outlives the CA', async () => {
    const { cert, key } = await selfSigned({ days: 30 });
    const ca = {
      version: 1 as const,
      source: 'uploaded' as const,
      createdAt: new Date().toISOString(),
      certificate: cert,
      privateKey: key,
      dnsSuffix: SUFFIX,
    };
    const chain = await signLcCsrWithOperatorCa(
      ca,
      await csrFor([{ type: 'dns', value: DNS }]),
      DNS,
    );
    const leaf = new x509.X509Certificate(chain);
    expect(leaf.notAfter.getTime()).toBeLessThanOrEqual(
      new x509.X509Certificate(cert).notAfter.getTime(),
    );
  });

  it('refuses another DNS name, an extra IP name and a CSR whose signature does not verify', async () => {
    const ca = await generateLcOperatorCa(SUFFIX);
    await expect(
      signLcCsrWithOperatorCa(ca, await csrFor([{ type: 'dns', value: 'other.example' }]), DNS),
    ).rejects.toThrow(/not the DNS name/);
    await expect(
      signLcCsrWithOperatorCa(
        ca,
        await csrFor([
          { type: 'dns', value: DNS },
          { type: 'ip', value: '10.0.0.1' },
        ]),
        DNS,
      ),
    ).rejects.toThrow(/exactly one/);
    const good = new x509.Pkcs10CertificateRequest(await csrFor([{ type: 'dns', value: DNS }]));
    const raw = new Uint8Array(good.rawData);
    raw[raw.length - 5] = (raw[raw.length - 5] ?? 0) ^ 0xff;
    const tampered = new x509.Pkcs10CertificateRequest(raw).toString('pem');
    await expect(signLcCsrWithOperatorCa(ca, tampered, DNS)).rejects.toThrow(/does not verify/);
  });
});

describe('controller domain suffix', () => {
  it('limits a generated CA with a critical Name Constraints permitted subtree', async () => {
    const ca = await generateLcOperatorCa('LC.Example.com');
    expect(ca.dnsSuffix).toBe('lc.example.com');
    const ext = new x509.X509Certificate(ca.certificate).getExtension('2.5.29.30');
    expect(ext?.critical).toBe(true);
    const constraints = AsnConvert.parse(ext?.value ?? new ArrayBuffer(0), NameConstraints);
    expect(constraints.permittedSubtrees?.map((t) => t.base.dNSName)).toEqual(['lc.example.com']);
    expect(constraints.excludedSubtrees).toBeUndefined();
  });

  it('refuses a suffix with a leading dot, a wildcard or no dot', async () => {
    expect(lcDnsSuffixProblem('.site.example')).not.toBeNull();
    expect(lcDnsSuffixProblem('*.site.example')).not.toBeNull();
    expect(lcDnsSuffixProblem('example')).not.toBeNull();
    expect(lcDnsSuffixProblem('lc.example.com')).toBeNull();
    await expect(generateLcOperatorCa('.bad')).rejects.toThrow(/leading dot/);
    const { cert, key } = await selfSigned();
    expect(checkUploadedLcOperatorCa(cert, key, '.bad')).toHaveProperty('problem');
  });

  it('matches subdomains only, never the suffix itself or a lookalike', () => {
    expect(isUnderDnsSuffix('lc01.site.example', 'site.example')).toBe(true);
    expect(isUnderDnsSuffix('site.example', 'site.example')).toBe(false);
    expect(isUnderDnsSuffix('lc01.evilsite.example', 'site.example')).toBe(false);
  });

  it('signs only names under the suffix, also with an uploaded CA', async () => {
    const { cert, key } = await selfSigned({ permitted: ['lc.other.example'] });
    const checked = checkUploadedLcOperatorCa(cert, key, 'lc.other.example');
    if (!('ca' in checked)) throw new Error(checked.problem);
    const csr = await csrFor([{ type: 'dns', value: DNS }]);
    await expect(signLcCsrWithOperatorCa(checked.ca, csr, DNS)).rejects.toThrow(
      /not under the controller domain suffix/,
    );
  });

  it('signs nothing with a stored CA that has no suffix', async () => {
    const ca = await generateLcOperatorCa(SUFFIX);
    const legacy = parseLcOperatorCa(JSON.stringify({ ...ca, dnsSuffix: undefined }));
    expect(legacy?.dnsSuffix).toBeNull();
    if (legacy == null) throw new Error('legacy bundle did not parse');
    const csr = await csrFor([{ type: 'dns', value: DNS }]);
    await expect(signLcCsrWithOperatorCa(legacy, csr, DNS)).rejects.toThrow(
      /no controller domain suffix/,
    );
  });
});

describe('lcOperatorCaBundleProblem (AUTH-I2, PL-I4)', () => {
  it('passes a generated CA and refuses a stored bundle the upload would refuse', async () => {
    const ca = await generateLcOperatorCa(SUFFIX);
    expect(lcOperatorCaBundleProblem(ca)).toBeNull();
    const unconstrained = await selfSigned({ permitted: null });
    const seeded = {
      ...ca,
      source: 'uploaded' as const,
      certificate: unconstrained.cert,
      privateKey: unconstrained.key,
    };
    expect(lcOperatorCaBundleProblem(seeded)).toMatch(/Name Constraints/);
    expect(lcOperatorCaBundleProblem({ ...ca, dnsSuffix: 'com' })).not.toBeNull();
    expect(lcOperatorCaBundleProblem({ ...ca, dnsSuffix: null })).not.toBeNull();
    const leaf = await selfSigned({ ca: false });
    expect(
      lcOperatorCaBundleProblem({ ...ca, certificate: leaf.cert, privateKey: leaf.key }),
    ).toMatch(/not a CA/);
    const noSign = await selfSigned({ usage: x509.KeyUsageFlags.digitalSignature });
    expect(
      lcOperatorCaBundleProblem({ ...ca, certificate: noSign.cert, privateKey: noSign.key }),
    ).toMatch(/keyCertSign/);
    const other = await selfSigned();
    expect(lcOperatorCaBundleProblem({ ...ca, privateKey: other.key })).toMatch(/private key/);
    expect(lcOperatorCaBundleProblem({ ...ca, certificate: 'garbage' })).toMatch(/parse/);
  });
});
