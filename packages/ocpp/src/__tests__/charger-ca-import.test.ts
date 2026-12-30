// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Importing an authority for charger certificates. What is accepted must sign a certificate that
// OpenSSL accepts, so the accepted cases end in a real TLS handshake. Every key is made here.

import 'reflect-metadata';
import crypto, { X509Certificate, webcrypto } from 'node:crypto';
import tls from 'node:tls';
import * as x509 from '@peculiar/x509';
import { beforeAll, describe, expect, it } from 'vitest';
import { checkImportedChargerCa } from '../services/pki/charger-ca-import.js';
import type { ChargerCaImport } from '../services/pki/charger-ca-import.js';
import { generateChargerCa, issueChargerCertificate } from '../services/pki/charger-ca.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const DAY = 86_400_000;
const YEARS_10 = 3650 * DAY;
const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const PASSWORD = 'correct horse';

interface Made {
  name: string;
  cert: string;
  keys: CryptoKeyPair;
  key: string;
}

interface Shape {
  issuer?: Made;
  validTo?: Date;
  validFrom?: Date;
  ca?: boolean;
  pathLength?: number;
  usage?: x509.KeyUsageFlags;
  extended?: string[];
  algorithm?: EcKeyGenParams | RsaHashedKeyGenParams;
}

async function make(name: string, shape: Shape = {}): Promise<Made> {
  const algorithm = shape.algorithm ?? EC;
  const keys = (await webcrypto.subtle.generateKey(algorithm, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const issuer = shape.issuer;
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: crypto.randomBytes(8).toString('hex').replace(/^./, '1'),
    subject: name,
    issuer: issuer?.name ?? name,
    notBefore: shape.validFrom ?? new Date(Date.now() - 30 * DAY),
    notAfter: shape.validTo ?? new Date(Date.now() + YEARS_10),
    signingAlgorithm:
      issuer == null
        ? { hash: 'SHA-256', ...algorithm }
        : { ...EC, ...issuer.keys.privateKey.algorithm },
    publicKey: keys.publicKey,
    signingKey: (issuer?.keys ?? keys).privateKey,
    extensions: [
      new x509.BasicConstraintsExtension(shape.ca ?? true, shape.pathLength, true),
      new x509.KeyUsagesExtension(shape.usage ?? x509.KeyUsageFlags.keyCertSign, true),
      ...(shape.extended == null ? [] : [new x509.ExtendedKeyUsageExtension(shape.extended)]),
    ],
  });
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
  const key = crypto
    .createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    .export({ format: 'pem', type: 'pkcs8' });
  return { name, cert: cert.toString('pem'), keys, key };
}

/** What was accepted, with its private key as the CSMS signs with it. */
const usable = (result: Awaited<ReturnType<typeof checkImportedChargerCa>>) => {
  if ('problem' in result) throw new Error(result.problem);
  const { privateKey } = result.ca;
  if (privateKey == null) throw new Error('no private key');
  return { ...result.ca, privateKey };
};

const locked = (key: string): string =>
  crypto.createPrivateKey(key).export({
    format: 'pem',
    type: 'pkcs8',
    cipher: 'aes-256-cbc',
    passphrase: PASSWORD,
  });

const check = (input: Partial<ChargerCaImport> & Pick<ChargerCaImport, 'certificate'>) =>
  checkImportedChargerCa({ chain: [], privateKey: '', organizationName: 'Example', ...input });

/** The problem the import names; throws when it accepts. */
async function problem(
  input: Partial<ChargerCaImport> & Pick<ChargerCaImport, 'certificate'>,
): Promise<string> {
  const result = await check(input);
  if (!('problem' in result)) throw new Error('accepted');
  return result.problem;
}

/** A charger with a certificate of the authority signs in at a server that trusts `trusted`. */
async function handshake(
  ca: { certificate: string; chain: string | null; privateKey: string },
  trusted: string[],
): Promise<string> {
  const keys = (await webcrypto.subtle.generateKey(EC, true, ['sign', 'verify'])) as CryptoKeyPair;
  const request = await x509.Pkcs10CertificateRequestGenerator.create({
    name: [{ CN: ['CP-1'] }],
    keys,
    signingAlgorithm: EC,
  });
  const issued = await issueChargerCertificate(
    { id: 'cca_1', organizationName: 'Example', ...ca },
    request.toString('pem'),
    'CP-1',
    new Date(),
    [],
  );
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
  const key = crypto
    .createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    .export({ format: 'pem', type: 'pkcs8' });
  const own = await make('CN=server');
  const server = tls.createServer({
    cert: own.cert,
    key: own.key,
    ca: trusted,
    requestCert: true,
    rejectUnauthorized: false,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as { port: number };
    const seen = new Promise<string>((resolve) => {
      server.once('secureConnection', (socket) => {
        resolve(socket.authorized ? 'authorized' : String(socket.authorizationError));
        socket.destroy();
      });
    });
    const client = tls.connect({
      port,
      host: '127.0.0.1',
      cert: issued.chainPem,
      key,
      rejectUnauthorized: false,
    });
    client.on('error', () => undefined);
    return await seen;
  } finally {
    server.close();
  }
}

describe('importing a charger certificate authority', () => {
  let root: Made;
  let middle: Made;
  let sub: Made;

  beforeAll(async () => {
    root = await make('CN=Company Root');
    middle = await make('CN=Company Middle', { issuer: root });
    sub = await make('CN=Company Chargers', { issuer: middle, pathLength: 0 });
  });

  it('accepts a root, and what it signs signs in', async () => {
    const result = await check({ certificate: root.cert, privateKey: root.key });
    if ('problem' in result) throw new Error(result.problem);
    expect(result.ca).toMatchObject({
      organizationName: 'Example',
      chain: null,
      fingerprint: new X509Certificate(root.cert).fingerprint256,
      hasNameConstraints: false,
    });
    await expect(handshake(usable(result), [result.ca.certificate])).resolves.toBe('authorized');
  });

  it('accepts an intermediate with its chain in any order, and what it signs signs in', async () => {
    const result = await check({
      certificate: sub.cert,
      chain: [root.cert, middle.cert],
      privateKey: sub.key,
    });
    if ('problem' in result) throw new Error(result.problem);
    expect(result.ca.chain?.match(/BEGIN/g)).toHaveLength(2);
    // Stored from the issuer up to the root.
    const [first] = result.ca.chain?.split(/(?<=END CERTIFICATE-----)\n/) ?? [];
    expect(new X509Certificate(first ?? '').subject).toBe('CN=Company Middle');
    const trusted = [result.ca.certificate, result.ca.chain ?? ''];
    await expect(handshake(usable(result), trusted)).resolves.toBe('authorized');
  });

  it('signs no name of a host with an imported authority either', async () => {
    const result = await check({ certificate: root.cert, privateKey: root.key });
    if ('problem' in result) throw new Error(result.problem);
    const keys = (await webcrypto.subtle.generateKey(EC, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    for (const name of ['csms.example.com', '10.0.0.1', 'gateway']) {
      const request = await x509.Pkcs10CertificateRequestGenerator.create({
        name: [{ CN: [name] }],
        keys,
        signingAlgorithm: EC,
      });
      await expect(
        issueChargerCertificate(
          { id: 'cca_1', ...usable(result) },
          request.toString('pem'),
          name,
          new Date(),
          ['gateway'],
        ),
      ).rejects.toThrow('The name is not allowed');
    }
  });

  it('accepts an RSA authority', async () => {
    const rsa = await make('CN=RSA Root', {
      algorithm: {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      } as RsaHashedKeyGenParams,
    });
    const result = await check({ certificate: rsa.cert, privateKey: rsa.key });
    if ('problem' in result) throw new Error(result.problem);
    await expect(handshake(usable(result), [result.ca.certificate])).resolves.toBe('authorized');
  });

  it('says that an authority the CSMS made keeps the hosts of the CSMS out', async () => {
    const made = await generateChargerCa('Example', ['csms.example.com'], new Date());
    const result = await check({ certificate: made.certificate, privateKey: made.privateKey });
    expect(result).toMatchObject({ ca: { hasNameConstraints: true } });
  });

  it('opens a private key with its password and stores it without', async () => {
    const result = await check({
      certificate: root.cert,
      privateKey: locked(root.key),
      password: PASSWORD,
    });
    if ('problem' in result) throw new Error(result.problem);
    expect(result.ca.privateKey).toBe(root.key);
  });

  it('accepts an authority without its private key, after every other check', async () => {
    for (const privateKey of [undefined, '', '  \n']) {
      await expect(check({ certificate: root.cert, privateKey })).resolves.toMatchObject({
        ca: { privateKey: null, fingerprint: new X509Certificate(root.cert).fingerprint256 },
      });
    }
    await expect(problem({ certificate: sub.cert })).resolves.toBe('chain_incomplete');
    const weak = await make('CN=Weak', {
      algorithm: {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 1024,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      } as RsaHashedKeyGenParams,
    });
    await expect(problem({ certificate: weak.cert })).resolves.toBe('key_not_accepted');
  });

  it('refuses a private key without its password, or with a wrong one', async () => {
    const privateKey = locked(root.key);
    await expect(problem({ certificate: root.cert, privateKey })).resolves.toBe(
      'password_required',
    );
    await expect(problem({ certificate: root.cert, privateKey, password: 'wrong' })).resolves.toBe(
      'wrong_password',
    );
  });

  it('refuses the private key of another certificate, and what is none', async () => {
    const certificate = root.cert;
    await expect(problem({ certificate, privateKey: middle.key })).resolves.toBe('other_key');
    await expect(problem({ certificate, privateKey: 'nonsense' })).resolves.toBe('key_unreadable');
    await expect(problem({ certificate, privateKey: root.key + middle.key })).resolves.toBe(
      'key_unreadable',
    );
  });

  it('refuses a certificate that may not sign certificates', async () => {
    const leaf = await make('CN=leaf', { ca: false });
    const other = await make('CN=other', { usage: x509.KeyUsageFlags.cRLSign });
    for (const { cert, key } of [leaf, other]) {
      await expect(problem({ certificate: cert, privateKey: key })).resolves.toBe('no_authority');
    }
  });

  it('refuses an authority for server certificates only: OpenSSL refuses its chargers', async () => {
    const web = await make('CN=web only', { extended: [x509.ExtendedKeyUsage.serverAuth] });
    await expect(problem({ certificate: web.cert, privateKey: web.key })).resolves.toBe(
      'no_client_certificates',
    );
    const both = await make('CN=both', {
      extended: [x509.ExtendedKeyUsage.serverAuth, x509.ExtendedKeyUsage.clientAuth],
    });
    await expect(check({ certificate: both.cert, privateKey: both.key })).resolves.toHaveProperty(
      'ca',
    );
  });

  it('refuses one that ended, ends within 13 months or is not valid yet', async () => {
    const ended = await make('CN=ended', { validTo: new Date(Date.now() - DAY) });
    const soon = await make('CN=soon', { validTo: new Date(Date.now() + 390 * DAY) });
    const later = await make('CN=later', { validFrom: new Date(Date.now() + DAY) });
    await expect(problem({ certificate: ended.cert, privateKey: ended.key })).resolves.toBe(
      'ended',
    );
    await expect(problem({ certificate: soon.cert, privateKey: soon.key })).resolves.toBe(
      'ends_too_soon',
    );
    await expect(problem({ certificate: later.cert, privateKey: later.key })).resolves.toBe(
      'not_valid_yet',
    );
  });

  it('refuses an intermediate whose chain does not reach a root', async () => {
    const privateKey = sub.key;
    await expect(problem({ certificate: sub.cert, privateKey })).resolves.toBe('chain_incomplete');
    await expect(
      problem({ certificate: sub.cert, chain: [middle.cert], privateKey }),
    ).resolves.toBe('chain_incomplete');
  });

  it('refuses a certificate in the chain that does not belong there', async () => {
    const other = await make('CN=Other Root');
    await expect(
      problem({ certificate: root.cert, chain: [other.cert], privateKey: root.key }),
    ).resolves.toBe('chain_not_needed');
  });

  it('refuses a chain that ended, ends before the authority or allows no authority below', async () => {
    const ended = await make('CN=Ended Root', { validTo: new Date(Date.now() + 100 * DAY) });
    const under = await make('CN=Under', { issuer: ended });
    await expect(
      problem({ certificate: under.cert, chain: [ended.cert], privateKey: under.key }),
    ).resolves.toBe('chain_ends_first');
    const narrow = await make('CN=Narrow Root', { pathLength: 0 });
    const below = await make('CN=Below', { issuer: narrow });
    await expect(
      problem({ certificate: below.cert, chain: [narrow.cert], privateKey: below.key }),
    ).resolves.toBe('chain_not_allowed');
  });

  it('takes exactly one certificate in each field', async () => {
    const privateKey = root.key;
    for (const certificate of ['', 'nonsense', `${root.cert}\n${middle.cert}`]) {
      await expect(problem({ certificate, privateKey })).resolves.toBe('certificate_unreadable');
    }
    await expect(
      problem({
        certificate: sub.cert,
        chain: [`${middle.cert}\n${root.cert}`],
        privateKey: sub.key,
      }),
    ).resolves.toBe('chain_unreadable');
  });

  it('refuses an organization name that fits no certificate', async () => {
    for (const organizationName of ['  ', 'x'.repeat(65)]) {
      await expect(
        problem({ certificate: root.cert, privateKey: root.key, organizationName }),
      ).resolves.toBe('organization_name');
    }
  });

  it('names no part of the private key in what it refuses', async () => {
    const results = await Promise.all([
      check({ certificate: root.cert, privateKey: middle.key }),
      check({ certificate: root.cert, privateKey: locked(root.key), password: 'wrong' }),
      check({ certificate: root.cert, privateKey: middle.key.replace('MIG', 'XYZ') }),
    ]);
    expect(results.every((r) => Object.keys(r).join() === 'problem')).toBe(true);
  });
});
