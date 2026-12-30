// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The authority that signs charger certificates. What a certificate can do is checked by OpenSSL in
// a real TLS handshake, never by reading its fields only.

import 'reflect-metadata';
import crypto, { X509Certificate, webcrypto } from 'node:crypto';
import tls from 'node:tls';
import { AsnConvert } from '@peculiar/asn1-schema';
import { NameConstraints } from '@peculiar/asn1-x509';
import * as x509 from '@peculiar/x509';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@evtivity/database', () => ({ client: vi.fn() }));

import {
  chargerCsrDecision,
  chargerNameProblem,
  generateChargerCa,
  issueChargerCertificate,
  readChargerCsr,
} from '../services/pki/charger-ca.js';
import type { ChargerCa, ChargerCsrFacts } from '../services/pki/charger-ca.js';
import { generateLcOperatorCa } from '../services/pki/lc-operator-ca.js';
import { createLocalContractCa } from '../services/pki/local-contract-ca.js';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const DAY = 86_400_000;
const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const CSMS_HOST = 'csms.example.com';
/** Node has no name for OpenSSL's `excluded subtree violation`; the control case shows the cause. */
const EXCLUDED = 'UNSPECIFIED';

async function pkcs8(key: CryptoKey): Promise<string> {
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', key));
  return crypto
    .createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
    .export({ format: 'pem', type: 'pkcs8' });
}

async function csr(
  name: x509.JsonName | x509.Name,
  algorithm: EcKeyGenParams | RsaHashedKeyGenParams = EC,
): Promise<{ pem: string; key: string }> {
  const keys = (await webcrypto.subtle.generateKey(algorithm, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const request = await x509.Pkcs10CertificateRequestGenerator.create({
    name,
    keys,
    signingAlgorithm: { hash: 'SHA-256', ...algorithm },
  });
  return { pem: request.toString('pem'), key: await pkcs8(keys.privateKey) };
}

const charger = (cn: string) => csr([{ CN: [cn] }]);

async function makeCa(now = new Date(), hosts: string[] = [CSMS_HOST]): Promise<ChargerCa> {
  const generated = await generateChargerCa('Example Charging GmbH', hosts, now);
  return { id: 'cca_test', organizationName: 'Example Charging GmbH', chain: null, ...generated };
}

/** A certificate for `host` signed by the authority's own private key, as a thief of it could make. */
async function serverCertificate(
  ca: { certificate: string; privateKey: string },
  names: { type: 'dns' | 'ip'; value: string }[],
  commonName?: string,
): Promise<{ cert: string; key: string }> {
  const keys = (await webcrypto.subtle.generateKey(EC, true, ['sign', 'verify'])) as CryptoKeyPair;
  const algorithm = { name: 'ECDSA', namedCurve: 'P-384', hash: 'SHA-384' };
  const signingKey = (await webcrypto.subtle.importKey(
    'pkcs8',
    crypto.createPrivateKey(ca.privateKey).export({ format: 'der', type: 'pkcs8' }),
    algorithm,
    false,
    ['sign'],
  )) as CryptoKey;
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: '05',
    subject: new x509.Name(
      commonName == null ? 'O=Someone' : [{ CN: [{ utf8String: commonName }] }],
    ),
    issuer: new x509.X509Certificate(ca.certificate).subject,
    notBefore: new Date(Date.now() - DAY),
    notAfter: new Date(Date.now() + DAY),
    signingAlgorithm: algorithm,
    publicKey: keys.publicKey,
    signingKey,
    extensions: names.length > 0 ? [new x509.SubjectAlternativeNameExtension(names)] : [],
  });
  return { cert: cert.toString('pem'), key: await pkcs8(keys.privateKey) };
}

/** A real handshake: what the server thinks of the client certificate, and the client of the server. */
async function handshake(options: {
  server: { cert: string; key: string };
  serverTrusts: string[];
  client?: { cert: string; key: string };
  clientTrusts?: string[];
  servername?: string;
}): Promise<{ client: string; server: string }> {
  const listener = tls.createServer({
    cert: options.server.cert,
    key: options.server.key,
    ca: options.serverTrusts,
    requestCert: true,
    rejectUnauthorized: false,
  });
  const client = new Promise<string>((resolve, reject) => {
    listener.once('secureConnection', (socket) => {
      resolve(socket.authorized ? 'authorized' : String(socket.authorizationError));
      socket.on('error', () => {});
      socket.end();
    });
    listener.once('tlsClientError', reject);
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address() as import('node:net').AddressInfo;
  const socket = tls.connect({
    port,
    host: '127.0.0.1',
    servername: options.servername ?? CSMS_HOST,
    ca: options.clientTrusts ?? options.serverTrusts,
    rejectUnauthorized: false,
    ...(options.client ?? {}),
  });
  socket.on('error', () => {});
  await new Promise<void>((resolve) => socket.once('secureConnect', resolve));
  const seenServer = socket.authorized ? 'authorized' : String(socket.authorizationError);
  const seenClient = await client;
  socket.destroy();
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  return { client: seenClient, server: seenServer };
}

let ca: ChargerCa;
let server: { cert: string; key: string };

beforeAll(async () => {
  ca = await makeCa();
  const other = await makeCa(new Date(), []);
  server = await serverCertificate(other, [{ type: 'dns', value: CSMS_HOST }]);
}, 30_000);

describe('chargerCsrDecision', () => {
  const facts: ChargerCsrFacts = {
    securityProfile: 2,
    blocked: false,
    runOpen: true,
    signedInWithCertificate: false,
    csr: { commonNames: ['CS-1'], keyAccepted: true },
    ownNames: { identity: 'CS-1', serialNumber: 'SN-9' },
    nameUsedByAnother: false,
    servedHosts: [CSMS_HOST, 'localhost'],
    signedLast24h: 0,
  };
  const pending = (reason: string) => ({ sign: false, answer: 'pending', reason });
  const rejected = (reason: string) => ({ sign: false, answer: 'Rejected', reason });

  it('signs for the OCPP identity or the serial number of the charger, while a run is open', () => {
    expect(chargerCsrDecision(facts)).toEqual({ sign: true, commonName: 'CS-1' });
    expect(
      chargerCsrDecision({ ...facts, csr: { commonNames: ['SN-9'], keyAccepted: true } }),
    ).toEqual({ sign: true, commonName: 'SN-9' });
    expect(chargerCsrDecision({ ...facts, securityProfile: 1 })).toMatchObject({ sign: true });
  });

  it('signs for its own identity, also when another charger reports that as its serial number', () => {
    expect(chargerCsrDecision({ ...facts, nameUsedByAnother: true })).toEqual({
      sign: true,
      commonName: 'CS-1',
    });
  });

  it('signs for an identity with stars, as European charger numbers have them', () => {
    const name = 'DE*ABC*E1';
    expect(
      chargerCsrDecision({
        ...facts,
        csr: { commonNames: [name], keyAccepted: true },
        ownNames: { identity: name, serialNumber: null },
      }),
    ).toEqual({ sign: true, commonName: name });
  });

  it('signs without a run for a charger that signed in with its certificate', () => {
    expect(
      chargerCsrDecision({
        ...facts,
        securityProfile: 3,
        runOpen: false,
        signedInWithCertificate: true,
      }),
    ).toMatchObject({ sign: true });
  });

  it.each<[string, Partial<ChargerCsrFacts>, unknown]>([
    ['security profile 0, even with a run', { securityProfile: 0 }, pending('no_credentials')],
    ['a blocked charger', { blocked: true }, rejected('blocked')],
    ['a password and no open run', { runOpen: false }, pending('no_open_run')],
    [
      'security profile 3 with the certificate of its Local Controller and no run',
      { securityProfile: 3, runOpen: false },
      pending('no_open_run'),
    ],
    [
      'a serial number another charger has too',
      { csr: { commonNames: ['SN-9'], keyAccepted: true }, nameUsedByAnother: true },
      pending('serial_number_shared'),
    ],
    [
      'the name of another charger',
      { csr: { commonNames: ['CS-2'], keyAccepted: true }, nameUsedByAnother: true },
      pending('name_not_own'),
    ],
    [
      'a serial number that reads as a web address',
      {
        csr: { commonNames: ['*.example.com'], keyAccepted: true },
        ownNames: { identity: 'CS-1', serialNumber: '*.example.com' },
      },
      pending('name_not_allowed'),
    ],
    [
      'an identity that is a host of the CSMS',
      {
        csr: { commonNames: ['LocalHost'], keyAccepted: true },
        ownNames: { identity: 'LocalHost', serialNumber: null },
      },
      pending('name_not_allowed'),
    ],
    ['no name', { csr: { commonNames: [], keyAccepted: true } }, pending('not_one_name')],
    [
      'two names, one of them its own',
      { csr: { commonNames: ['CS-1', 'CS-2'], keyAccepted: true } },
      pending('not_one_name'),
    ],
    [
      'a name nobody has',
      { csr: { commonNames: ['cs-1'], keyAccepted: true } },
      pending('name_not_own'),
    ],
    [
      'an empty name of a charger without a serial number',
      {
        csr: { commonNames: [''], keyAccepted: true },
        ownNames: { identity: 'CS-1', serialNumber: '' },
      },
      pending('name_not_allowed'),
    ],
    [
      'a weak key',
      { csr: { commonNames: ['CS-1'], keyAccepted: false } },
      pending('key_not_accepted'),
    ],
    ['the sixth certificate in 24 hours', { signedLast24h: 5 }, pending('daily_limit')],
  ])('does not sign for %s', (_name, change, expected) => {
    expect(chargerCsrDecision({ ...facts, ...change })).toEqual(expected);
  });

  it('signs the fifth certificate in 24 hours', () => {
    expect(chargerCsrDecision({ ...facts, signedLast24h: 4 })).toMatchObject({ sign: true });
  });
});

describe('chargerNameProblem', () => {
  const hosts = [CSMS_HOST, 'localhost', 'csms'];

  it.each([
    'DE*ABC*E1',
    'CS-0001',
    'SN_4711',
    '3232235777',
    'abc+def=|x',
    'localhost2',
    'l*x',
    'csms*q*com',
    // The parts would have to share a letter of the host.
    'local*lhost',
    `${'*a'.repeat(31)}*b`,
    'x'.repeat(64),
  ])('allows %s', (name) => {
    expect(chargerNameProblem(name, hosts)).toBeNull();
  });

  it.each([
    ['a host name', 'csms.example.com'],
    ['a fully qualified one', 'csms.example.com.'],
    ['a wildcard', '*'],
    ['a wildcard under a domain', '*.example.com'],
    ['a port', 'host:8443'],
    ['a path', 'a/b'],
    ['an email address', 'a@b'],
    ['an IPv4 address', '192.0.2.7'],
    ['an IPv6 address', '2001:db8::7'],
    ['a space', 'CS 1'],
    ['a control character', 'CS\u0000'],
    ['a line break', 'CS\n1'],
    ['a letter outside ASCII', 'cѕms'],
    ['a full width dot', 'csms\uff0eexample'],
    ['nothing', ''],
    ['more than an X.509 name holds', 'x'.repeat(65)],
    ['a host of the CSMS without a dot', 'csms'],
    ['the same in other letters', 'LOCALHOST'],
    ['a star pattern of a host', 'l*t'],
    ['a star pattern of a host with dots', 'CSMS*com'],
    ['a star that stands for nothing', 'csms*'],
    ['more stars than one', '*cal*ost*'],
    ['stars only', '***'],
  ])('refuses %s', (_what, name) => {
    expect(chargerNameProblem(name, hosts)).not.toBeNull();
  });
});

describe('readChargerCsr', () => {
  it('reads every common name and accepts elliptic curve keys of 256 bits or more', async () => {
    expect(readChargerCsr((await csr([{ CN: ['A'] }, { O: ['X'] }, { CN: ['B'] }])).pem)).toEqual({
      commonNames: ['A', 'B'],
      keyAccepted: true,
    });
    const p384 = await csr([{ CN: ['A'] }], { name: 'ECDSA', namedCurve: 'P-384' });
    expect(readChargerCsr(p384.pem)).toMatchObject({ keyAccepted: true });
  });

  it('accepts an RSA key of 2048 bits and none of 1024', async () => {
    const rsa = (modulusLength: number) =>
      csr([{ CN: ['A'] }], {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      });
    expect(readChargerCsr((await rsa(2048)).pem)).toMatchObject({ keyAccepted: true });
    expect(readChargerCsr((await rsa(1024)).pem)).toMatchObject({ keyAccepted: false });
  });
});

describe('generateChargerCa', () => {
  it('makes an ECDSA P-384 authority for 10 years that signs end certificates only', async () => {
    const now = new Date('2027-01-10T12:00:00Z');
    const made = await generateChargerCa('Example Charging GmbH', [CSMS_HOST], now);
    const cert = new x509.X509Certificate(made.certificate);
    const node = new X509Certificate(made.certificate);
    expect(cert.publicKey.algorithm).toMatchObject({ name: 'ECDSA', namedCurve: 'P-384' });
    expect(cert.signatureAlgorithm).toMatchObject({ name: 'ECDSA', hash: { name: 'SHA-384' } });
    expect(await cert.isSelfSigned()).toBe(true);
    expect(cert.subjectName.getField('O')).toEqual(['Example Charging GmbH']);
    expect(cert.getExtension(x509.BasicConstraintsExtension)).toMatchObject({
      ca: true,
      pathLength: 0,
      critical: true,
    });
    expect(cert.getExtension(x509.KeyUsagesExtension)?.usages).toBe(
      x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
    );
    // A charger whose clock is behind still finds it valid.
    expect(made.validFrom).toEqual(new Date('2027-01-09T12:00:00Z'));
    expect(made.validTo).toEqual(new Date('2037-01-10T12:00:00Z'));
    expect(cert.notAfter).toEqual(made.validTo);
    expect(made.fingerprint).toBe(node.fingerprint256);
    expect(made.serialNumber).toBe(node.serialNumber);
    expect(node.checkPrivateKey(crypto.createPrivateKey(made.privateKey))).toBe(true);
  });

  it('makes an RSA authority for chargers that know only RSA', async () => {
    const made = await generateChargerCa('Example', [CSMS_HOST], new Date(), { rsa: true });
    const cert = new x509.X509Certificate(made.certificate);
    expect(cert.publicKey.algorithm).toMatchObject({
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 3072,
    });
    expect(cert.signatureAlgorithm).toMatchObject({
      name: 'RSASSA-PKCS1-v1_5',
      hash: { name: 'SHA-256' },
    });
    expect(await cert.isSelfSigned()).toBe(true);
    // InstallCertificate takes 5500 characters on OCPP 1.6 and 2.0.1.
    expect(made.certificate.length).toBeLessThan(3000);
  });

  it('excludes the hosts of the CSMS in an extension that is not critical', async () => {
    const extension = new x509.X509Certificate(ca.certificate).getExtension('2.5.29.30');
    expect(extension?.critical).toBe(false);
    const value = AsnConvert.parse(extension?.value ?? new ArrayBuffer(0), NameConstraints);
    expect(value.permittedSubtrees).toBeUndefined();
    expect(Array.from(value.excludedSubtrees ?? []).map((s) => s.base.dNSName)).toEqual([
      CSMS_HOST,
    ]);
    const none = await makeCa(new Date(), []);
    expect(new x509.X509Certificate(none.certificate).getExtension('2.5.29.30')).toBeNull();
  });

  it('writes a wildcard as its domain and an IP address as an address', async () => {
    const hosts = ['*.example.com', '[2001:DB8::7]', '::1', '192.0.2.4'];
    const made = await makeCa(new Date(), hosts);
    const extension = new x509.X509Certificate(made.certificate).getExtension('2.5.29.30');
    const value = AsnConvert.parse(extension?.value ?? new ArrayBuffer(0), NameConstraints);
    expect(
      Array.from(value.excludedSubtrees ?? []).map(({ base }) => base.dNSName ?? base.iPAddress),
    ).toEqual(['example.com', '2001:db8::7/128', '::1/128', '192.0.2.4/32']);
  });

  it('refuses an empty or too long organization name', async () => {
    await expect(generateChargerCa('  ', [], new Date())).rejects.toThrow(/organization name/);
    await expect(generateChargerCa('x'.repeat(65), [], new Date())).rejects.toThrow(
      /organization name/,
    );
  });

  it('cannot name a host of the CSMS: a TLS client that trusts it refuses such a certificate', async () => {
    const withIp = await makeCa(new Date(), [CSMS_HOST, '192.0.2.7', '[2001:db8::7]']);
    const forged = await serverCertificate(withIp, [{ type: 'dns', value: CSMS_HOST }]);
    const seen = await handshake({
      server: forged,
      serverTrusts: [withIp.certificate],
      servername: CSMS_HOST,
    });
    expect(seen.server).toBe(EXCLUDED);
    for (const ip of ['192.0.2.7', '2001:db8::7']) {
      const forgedIp = await serverCertificate(withIp, [{ type: 'ip', value: ip }]);
      const seenIp = await handshake({ server: forgedIp, serverTrusts: [withIp.certificate] });
      expect(seenIp.server).toBe(EXCLUDED);
    }
    // The control: without the exclusion the same certificate passes.
    const open = await makeCa(new Date(), []);
    const control = await handshake({
      server: await serverCertificate(open, [{ type: 'dns', value: CSMS_HOST }]),
      serverTrusts: [open.certificate],
    });
    expect(control.server).toBe('authorized');
  });
});

describe('a charger certificate shown by a server', () => {
  // Without the exclusion of generateChargerCa, so only the name rule stands between a charger
  // certificate and the CSMS: a TLS client reads the common name when there is no other name.
  it('is accepted for no host of the CSMS under any name the rule allows', async () => {
    const open = await makeCa(new Date(), []);
    const accepted: string[] = [];
    const names = [
      'CS-0001',
      'csms.example.com',
      'csms.example.com.',
      'CSMS.Example.COM',
      '*.example.com',
      'c*.example.com',
      '*',
      'DE*ABC*E1',
      'c*s',
      'local*',
      '*host',
      'localhost',
      'LOCALHOST',
      'csms',
      '192.0.2.7',
    ];
    const hosts = [CSMS_HOST, 'localhost', 'csms', 'de1abc2e1'];
    for (const name of names) {
      const identity = await serverCertificate(open, [], name);
      for (const host of hosts) {
        const seen = await handshake({
          server: identity,
          serverTrusts: [open.certificate],
          servername: host,
        });
        // Node compares the name itself; OpenSSL's own comparison must agree.
        const openssl = new X509Certificate(identity.cert).checkHost(host) != null;
        if (seen.server !== 'authorized' && !openssl) continue;
        accepted.push(name);
        expect(chargerNameProblem(name, hosts), `${name} for ${host}`).not.toBeNull();
      }
    }
    // The clients did accept some: the check above had something to refuse.
    expect(accepted).toEqual(
      expect.arrayContaining([
        'csms.example.com',
        'csms.example.com.',
        '*.example.com',
        'LOCALHOST',
      ]),
    );
    // A star without a dot is no wildcard for any of them.
    for (const name of ['CS-0001', 'DE*ABC*E1', 'c*s', 'local*', '*host', '*']) {
      expect(accepted).not.toContain(name);
    }
  }, 30_000);

  it('is accepted under a wildcard name although the authority excludes the host', async () => {
    // Why the exclusion alone is not enough: OpenSSL compares it with the name as text.
    const seen = await handshake({
      server: await serverCertificate(ca, [], '*.example.com'),
      serverTrusts: [ca.certificate],
    });
    expect(seen.server).toBe('authorized');
    expect(chargerNameProblem('*.example.com', [])).not.toBeNull();
  });
});

describe('issueChargerCertificate', () => {
  it('refuses a name no charger certificate may carry', async () => {
    const { pem } = await charger('*.example.com');
    await expect(issueChargerCertificate(ca, pem, '*.example.com', new Date(), [])).rejects.toThrow(
      /name/,
    );
  });

  it.each(['localhost', 'loc*'])('refuses %s, a host the CSMS serves', async (name) => {
    const { pem } = await charger(name);
    await expect(issueChargerCertificate(ca, pem, name, new Date(), ['localhost'])).rejects.toThrow(
      /name/,
    );
  });

  it('returns nothing the authority does not verify', async () => {
    const other = await makeCa();
    const { pem } = await charger('CS-1');
    await expect(
      issueChargerCertificate({ ...ca, privateKey: other.privateKey }, pem, 'CS-1', new Date(), []),
    ).rejects.toThrow(/does not verify/);
  });

  it('issues a client certificate OpenSSL accepts, for the name and the organization only', async () => {
    const request = await csr([{ CN: ['CS-1'] }, { O: ['Somebody else'] }, { OU: ['x'] }]);
    const issued = await issueChargerCertificate(ca, request.pem, 'CS-1', new Date(), []);
    const seen = await handshake({
      server,
      serverTrusts: [ca.certificate],
      client: { cert: issued.chainPem, key: request.key },
    });
    expect(seen.client).toBe('authorized');

    const leaf = new x509.X509Certificate(issued.chainPem);
    expect(leaf.subjectName.toJSON()).toEqual([{ CN: ['CS-1'] }, { O: ['Example Charging GmbH'] }]);
    expect(leaf.getExtension(x509.KeyUsagesExtension)?.usages).toBe(
      x509.KeyUsageFlags.digitalSignature,
    );
    expect(leaf.getExtension(x509.BasicConstraintsExtension)?.ca).toBe(false);
    expect(leaf.getExtension(x509.ExtendedKeyUsageExtension)).toBeNull();
    expect(leaf.getExtension(x509.SubjectAlternativeNameExtension)).toBeNull();
    expect(issued.fingerprint).toBe(new X509Certificate(issued.chainPem).fingerprint256);
    // The root is not in the chain: the charger has it.
    expect(issued.chainPem.match(/BEGIN CERTIFICATE/g)).toHaveLength(1);
  });

  it('issues for an RSA key as well', async () => {
    const request = await csr([{ CN: ['CS-1'] }], {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    });
    const issued = await issueChargerCertificate(ca, request.pem, 'CS-1', new Date(), []);
    const seen = await handshake({
      server,
      serverTrusts: [ca.certificate],
      client: { cert: issued.chainPem, key: request.key },
    });
    expect(seen.client).toBe('authorized');
  });

  it('starts 24 hours in the past and ends after 365 days', async () => {
    const now = new Date(Math.floor(Date.now() / 1000) * 1000);
    const issued = await issueChargerCertificate(ca, (await charger('CS-1')).pem, 'CS-1', now, []);
    const leaf = new x509.X509Certificate(issued.chainPem);
    expect(leaf.notBefore.getTime()).toBe(now.getTime() - DAY);
    expect(leaf.notAfter.getTime()).toBe(now.getTime() + 365 * DAY);
    expect(issued.validTo).toEqual(leaf.notAfter);
  });

  it('never outlives its authority, and an authority that ended signs nothing', async () => {
    const made = new Date(Date.now() - 9.9 * 365 * DAY);
    const old = await makeCa(made);
    const { pem } = await charger('CS-1');
    const issued = await issueChargerCertificate(old, pem, 'CS-1', new Date(), []);
    const end = new x509.X509Certificate(old.certificate).notAfter;
    expect(issued.validTo).toEqual(end);
    await expect(
      issueChargerCertificate(old, pem, 'CS-1', new Date(end.getTime() + 1), []),
    ).rejects.toThrow(/not valid/);
  });

  it('gives every certificate its own serial number of 128 bits', async () => {
    const { pem } = await charger('CS-1');
    const serials = await Promise.all(
      [1, 2, 3].map(async () => {
        const issued = await issueChargerCertificate(ca, pem, 'CS-1', new Date(), []);
        return new X509Certificate(issued.chainPem).serialNumber;
      }),
    );
    expect(new Set(serials).size).toBe(3);
    for (const serial of serials) expect(serial.length).toBeGreaterThan(24);
  });

  it('refuses a request for another name than the one it was asked to sign', async () => {
    const { pem } = await charger('CS-2');
    await expect(issueChargerCertificate(ca, pem, 'CS-1', new Date(), [])).rejects.toThrow(/name/);
  });

  it('refuses a request whose signature does not verify, and one with a weak key', async () => {
    const { pem } = await charger('CS-1');
    const der = Buffer.from(new x509.Pkcs10CertificateRequest(pem).rawData);
    der[der.length - 1] = (der[der.length - 1] ?? 0) ^ 1;
    const broken = x509.PemConverter.encode(der, 'CERTIFICATE REQUEST');
    await expect(issueChargerCertificate(ca, broken, 'CS-1', new Date(), [])).rejects.toThrow(
      /signature/,
    );
    const weak = await csr([{ CN: ['CS-1'] }], {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 1024,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    });
    await expect(issueChargerCertificate(ca, weak.pem, 'CS-1', new Date(), [])).rejects.toThrow(
      /key/,
    );
  });

  it('keeps a name that needs care exactly as asked', async () => {
    const name = '#05,CN=CS-2+O="x"';
    const request = await csr(new x509.Name([{ CN: [{ utf8String: name }] }]));
    const issued = await issueChargerCertificate(ca, request.pem, name, new Date(), []);
    expect(new x509.X509Certificate(issued.chainPem).subjectName.getField('CN')).toEqual([name]);
  });

  it('sends the intermediates of an authority that is no root, and never the root', async () => {
    const alg = { name: 'ECDSA', namedCurve: 'P-384', hash: 'SHA-384' };
    const pair = () =>
      webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']) as Promise<CryptoKeyPair>;
    const rootKeys = await pair();
    const subKeys = await pair();
    const usage = new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true);
    const dates = {
      notBefore: new Date(Date.now() - DAY),
      notAfter: new Date(Date.now() + 1000 * DAY),
    };
    const root = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: '01',
      name: 'CN=Company Root',
      keys: rootKeys,
      signingAlgorithm: alg,
      ...dates,
      extensions: [new x509.BasicConstraintsExtension(true, undefined, true), usage],
    });
    const sub = await x509.X509CertificateGenerator.create({
      serialNumber: '02',
      subject: 'CN=Company Chargers',
      issuer: root.subject,
      publicKey: subKeys.publicKey,
      signingKey: rootKeys.privateKey,
      signingAlgorithm: alg,
      ...dates,
      // A key identifier another method made: the certificates it signs must name this one.
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        usage,
        new x509.SubjectKeyIdentifierExtension('0102030405'),
      ],
    });
    const imported: ChargerCa = {
      id: 'cca_imported',
      organizationName: 'Company',
      certificate: sub.toString('pem'),
      chain: root.toString('pem'),
      privateKey: await pkcs8(subKeys.privateKey),
    };
    const request = await charger('CS-1');
    const issued = await issueChargerCertificate(imported, request.pem, 'CS-1', new Date(), []);
    const blocks = issued.chainPem.match(/-----BEGIN[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
    expect(blocks.map((pem) => new x509.X509Certificate(pem).subject)).toEqual([
      'CN=CS-1, O=Company',
      'CN=Company Chargers',
    ]);
    const seen = await handshake({
      server,
      serverTrusts: [root.toString('pem')],
      client: { cert: issued.chainPem, key: request.key },
    });
    expect(seen.client).toBe('authorized');
  });
});

describe('own chain', () => {
  it('keeps the charger authority, the Local Controller CA and the contract CA apart', async () => {
    const lc = await generateLcOperatorCa('lc.example.com');
    const contract = await createLocalContractCa();
    const roots = [contract.iso2, contract.iso20].flatMap((h) =>
      Object.values(h).map((entry: { cert: string }) => entry.cert),
    );
    expect(roots.length).toBeGreaterThan(6);
    // None signed another.
    const all = [ca.certificate, lc.certificate, ...roots].map((pem) => new X509Certificate(pem));
    const [own, controller, ...contracts] = all as [X509Certificate, X509Certificate];
    for (const [a, b] of [
      [own, controller],
      ...contracts.flatMap((c) => [
        [own, c],
        [controller, c],
      ]),
    ] as [X509Certificate, X509Certificate][]) {
      expect(a.checkIssued(b) && a.verify(b.publicKey)).toBe(false);
      expect(b.checkIssued(a) && b.verify(a.publicKey)).toBe(false);
    }

    // A server that trusts the charger authority refuses a certificate of the two others.
    const request = await charger('CS-1');
    const issued = await issueChargerCertificate(ca, request.pem, 'CS-1', new Date(), []);
    const refusedByOthers = await handshake({
      server,
      serverTrusts: [lc.certificate, ...roots],
      client: { cert: issued.chainPem, key: request.key },
    });
    expect(refusedByOthers.client).not.toBe('authorized');

    const fromController = await issueChargerCertificate(
      { ...ca, certificate: lc.certificate, privateKey: lc.privateKey },
      request.pem,
      'CS-1',
      new Date(),
      [],
    );
    const seenController = await handshake({
      server,
      serverTrusts: [ca.certificate],
      client: { cert: fromController.chainPem, key: request.key },
    });
    expect(seenController.client).not.toBe('authorized');
    const sub = contract.iso2.moSubCa2;
    const fromContract = await issueChargerCertificate(
      { ...ca, certificate: sub.cert, privateKey: sub.key ?? '' },
      request.pem,
      'CS-1',
      new Date(),
      [],
    );
    const seenContract = await handshake({
      server,
      serverTrusts: [ca.certificate],
      client: { cert: fromContract.chainPem, key: request.key },
    });
    expect(seenContract.client).not.toBe('authorized');
  });
});
