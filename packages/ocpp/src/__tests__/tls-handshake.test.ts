// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Security profiles 2 and 3 over a real TLS handshake: OcppServer listens with a
// test PKI made at test time (a CA, ECDSA and RSA server certificates and client
// certificates) and a station connects with wss://. No socket is mocked, so the
// Node TLS stack itself decides socket.authorized and getPeerCertificate(), the
// values authenticate.ts reads, and which protocol versions and cipher suites the
// listener accepts (tls-policy.ts, review OO-L1). A Node upgrade that changes
// certificate verification or the TLS defaults fails here.

// @peculiar/x509 resolves its services through tsyringe, which needs the polyfill first.
import 'reflect-metadata';
import { X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import argon2 from 'argon2';
import * as x509 from '@peculiar/x509';
import type postgres from 'postgres';
import WebSocket from 'ws';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The data plan reads go to the shipped values: without a database (CI) a real
// read waits on the connection and the handshakes time out.
vi.mock('@evtivity/database', async (importOriginal) => {
  const { DATA_PLAN_DEFAULTS } = await import('@evtivity/lib');
  return {
    ...(await importOriginal<typeof import('@evtivity/database')>()),
    getRegistrationPolicy: () => Promise.resolve('approval-required'),
    isLocalControllerEnabled: () => Promise.resolve(true),
    getDataPlanValues: (plan: keyof typeof DATA_PLAN_DEFAULTS) =>
      Promise.resolve(DATA_PLAN_DEFAULTS[plan]),
    readStationDataPlans: () => Promise.resolve(new Map()),
  };
});

// The listener options stay observable: OpenSSL's security level already refuses
// TLS 1.0 and 1.1 with any explicit cipher list, so only the options show that the
// listener sets its own floor too.
const httpsOptions = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock('node:https', async (importOriginal) => {
  const https = await importOriginal<typeof import('node:https')>();
  return {
    ...https,
    createServer: (options: Record<string, unknown>, ...rest: unknown[]) => {
      httpsOptions.last = options;
      return (https.createServer as (...args: unknown[]) => import('node:https').Server)(
        options,
        ...rest,
      );
    },
  };
});

import { OcppServer } from '../server/ocpp-server.js';
import { OCPP_TLS_CIPHERS } from '../server/tls-policy.js';

const webcrypto = globalThis.crypto;
x509.cryptoProvider.set(webcrypto);

const EC = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
} as const;
const SIGNING = { name: 'ECDSA', hash: 'SHA-256' } as const;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Leaf {
  cert: string;
  key: string;
}

interface Issuer {
  name: string;
  key: CryptoKey;
}

async function newKeys(algorithm: typeof EC | typeof RSA = EC): Promise<CryptoKeyPair> {
  return await webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
}

async function exportKey(key: CryptoKey): Promise<string> {
  const der = await webcrypto.subtle.exportKey('pkcs8', key);
  return x509.PemConverter.encode(der, 'PRIVATE KEY');
}

function randomSerial(): string {
  return webcrypto
    .getRandomValues(new Uint8Array(8))
    .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '01');
}

/** A self-signed CA valid from yesterday for 30 days. */
async function newCa(name: string): Promise<{ cert: string; issuer: Issuer }> {
  const keys = await newKeys();
  const now = Date.now();
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: randomSerial(),
    name,
    notBefore: new Date(now - DAY_MS),
    notAfter: new Date(now + 30 * DAY_MS),
    signingAlgorithm: SIGNING,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
    ],
  });
  return { cert: cert.toString('pem'), issuer: { name, key: keys.privateKey } };
}

/**
 * A leaf certificate signed by `issuer`, valid from `notBefore` to `notAfter`, with an
 * ECDSA key unless `rsa`, and a random serial unless `serial`.
 */
async function leafCert(
  issuer: Issuer,
  cn: string,
  notBefore: Date,
  notAfter: Date,
  extensions: x509.Extension[],
  opts: { rsa?: boolean; serial?: string } = {},
): Promise<Leaf> {
  const keys = await newKeys(opts.rsa === true ? RSA : EC);
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: opts.serial ?? randomSerial(),
    subject: `CN=${cn}`,
    issuer: issuer.name,
    notBefore,
    notAfter,
    signingAlgorithm: SIGNING,
    publicKey: keys.publicKey,
    signingKey: issuer.key,
    extensions,
  });
  return { cert: cert.toString('pem'), key: await exportKey(keys.privateKey) };
}

const CLIENT_AUTH = [new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.clientAuth])];

let ca: string;
let server: Leaf;
let rsaServer: Leaf;
let valid: Leaf;
let expired: Leaf;
let foreign: Leaf;
let otherOwner: Leaf;
let twin: Leaf;
let lcCert: Leaf;
const SP2_PASSWORD = 'tls-sp2-password-0123';
let sp2Hash = '';

// The test CA issues the ECDSA and RSA server certificates, a valid and an expired
// client certificate, a certificate registered to another station and a twin of the
// valid one (same serial, other key); a second CA the server does not trust issues
// the foreign one.
beforeAll(async () => {
  const now = Date.now();
  const testCa = await newCa('CN=EVtivity TLS Test CA');
  ca = testCa.cert;
  const serverExtensions = [
    new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
    new x509.SubjectAlternativeNameExtension([
      { type: 'dns', value: 'localhost' },
      { type: 'ip', value: '127.0.0.1' },
    ]),
  ];
  server = await leafCert(
    testCa.issuer,
    'localhost',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    serverExtensions,
  );
  rsaServer = await leafCert(
    testCa.issuer,
    'localhost',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    serverExtensions,
    { rsa: true },
  );
  valid = await leafCert(
    testCa.issuer,
    'SP3 Test Client',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    CLIENT_AUTH,
  );
  expired = await leafCert(
    testCa.issuer,
    'SP3 Expired Client',
    new Date(now - 30 * DAY_MS),
    new Date(now - DAY_MS),
    CLIENT_AUTH,
  );
  otherOwner = await leafCert(
    testCa.issuer,
    'SP3 Other Station',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    CLIENT_AUTH,
  );
  twin = await leafCert(
    testCa.issuer,
    'SP3 Twin Client',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    CLIENT_AUTH,
    { serial: new X509Certificate(valid.cert).serialNumber.toLowerCase() },
  );
  // The client certificate of a Local Controller's own connection (LC.082, LC.083).
  lcCert = await leafCert(
    testCa.issuer,
    'LC01',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    CLIENT_AUTH,
  );
  sp2Hash = await argon2.hash(SP2_PASSWORD);
  const foreignCa = await newCa('CN=Foreign Test CA');
  foreign = await leafCert(
    foreignCa.issuer,
    'SP3 Foreign Client',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    CLIENT_AUTH,
  );
});

/** Station id to its database id and security profile. */
const STATIONS: Record<string, { id: string; profile: 2 | 3; localControllerId?: string }> = {
  // Members of a Local Controller (LC.083): of the controller with the
  // certificate, of a controller whose certificate is no longer active.
  'TLS-MEMBER': { id: 'sta_tls_member', profile: 3, localControllerId: 'sta_tls_lc' },
  'TLS-MEMBER-REVOKED': {
    id: 'sta_tls_member_revoked',
    profile: 3,
    localControllerId: 'sta_tls_lc_revoked',
  },
  'TLS-NONMEMBER': { id: 'sta_tls_nonmember', profile: 3 },
  'TLS-VALID': { id: 'sta_tls_valid', profile: 3 },
  'TLS-NONE': { id: 'sta_tls_none', profile: 3 },
  'TLS-EXPIRED': { id: 'sta_tls_expired', profile: 3 },
  'TLS-FOREIGN': { id: 'sta_tls_foreign', profile: 3 },
  'TLS-NO-CA': { id: 'sta_tls_no_ca', profile: 3 },
  'TLS-OTHER': { id: 'sta_tls_other', profile: 3 },
  'TLS-TWIN': { id: 'sta_tls_twin', profile: 3 },
  'TLS-SP2': { id: 'sta_tls_sp2', profile: 2 },
};

/**
 * The client certificates registered to a station: TLS-OTHER holds only its own one,
 * TLS-TWIN only the twin (the serial of the valid one, another certificate), every
 * other station the valid, the expired and the foreign one.
 */
function registeredCertificates(stationDbId: string): string[] {
  if (stationDbId === 'sta_tls_other') return [otherOwner.cert];
  if (stationDbId === 'sta_tls_twin') return [twin.cert];
  if (stationDbId === 'sta_tls_lc') return [lcCert.cert];
  if (stationDbId === 'sta_tls_lc_revoked') return [];
  if (stationDbId.startsWith('sta_tls_member') || stationDbId === 'sta_tls_nonmember') return [];
  return [valid.cert, expired.cert, foreign.cert];
}

/** The metadata of the connection_logs rows the server wrote in the current test. */
const failures: Array<{ reason: string; error?: string }> = [];

// Tagged-template stand-in for postgres.js. The station lookup answers the station
// of STATIONS; the certificate lookup answers the registered certificates of that
// station with the serial (`registeredCertificates`), so for most stations only the
// TLS chain check can refuse the expired and the foreign one.
function createSql(): postgres.Sql {
  const sql = async (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = strings.join('?');
    if (text.includes('FROM charging_stations') && text.includes('basic_auth_password_hash')) {
      // By its station ID at the connection, by its database id once the password matched.
      const key = values[0] as string;
      const station = STATIONS[key] ?? Object.values(STATIONS).find((s) => s.id === key);
      return station == null
        ? []
        : [
            {
              id: station.id,
              security_profile: station.profile,
              pending_security_profile: null,
              basic_auth_password_hash: station.profile === 2 ? sp2Hash : null,
              availability: 'available',
              onboarding_status: 'accepted',
              local_controller_id: station.localControllerId ?? null,
            },
          ];
    }
    if (text.includes('FROM station_certificates')) {
      const serial = values[1] as string;
      return registeredCertificates(values[0] as string)
        .filter((cert) => new X509Certificate(cert).serialNumber.toUpperCase() === serial)
        .map((certificate) => ({ id: 1, certificate }));
    }
    if (text.includes('INSERT INTO connection_logs')) {
      const metadata = values.find(
        (value): value is { reason: string; error?: string } =>
          typeof value === 'object' && value != null && 'reason' in value,
      );
      if (metadata != null) failures.push(metadata);
      return [{ id: failures.length }];
    }
    return [];
  };
  const client = Object.assign(sql, {
    json: (value: unknown) => value,
    options: { max: 20 },
    begin: (work: (tx: unknown) => Promise<unknown>) => work(client),
  });
  return client as unknown as postgres.Sql;
}

let nextPort = 19960;
let ocppServer: OcppServer | null = null;

afterEach(async () => {
  failures.length = 0;
  if (ocppServer != null) {
    await ocppServer.stop();
    ocppServer = null;
  }
});

/**
 * Starts the server with TLS (the test CA as client CA, none for null; the ECDSA server
 * certificate unless `serverLeaf`) and returns the wss:// port.
 */
async function startTlsServer(
  clientCa: 'test-ca' | null = 'test-ca',
  serverLeaf?: Leaf,
): Promise<number> {
  const port = nextPort++;
  const tlsPort = nextPort++;
  const srv = new OcppServer({ sql: createSql() });
  ocppServer = srv;
  await srv.start({
    port,
    host: '127.0.0.1',
    tls: {
      cert: (serverLeaf ?? server).cert,
      key: (serverLeaf ?? server).key,
      ca: clientCa == null ? undefined : ca,
      port: tlsPort,
    },
  });
  return tlsPort;
}

type Handshake = { opened: true; authorized: boolean } | { opened: false; status: number };

function connect(
  port: number,
  stationId: string,
  client?: Leaf,
  headers?: Record<string, string>,
): Promise<Handshake> {
  return new Promise((resolvePromise, reject) => {
    const ws = new WebSocket(`wss://localhost:${String(port)}/${stationId}`, ['ocpp2.1'], {
      ca,
      ...(client != null ? { cert: client.cert, key: client.key } : {}),
      ...(headers != null ? { headers } : {}),
    });
    ws.on('open', () => {
      // The station side checked the server certificate against the test CA.
      const socket = (ws as unknown as { _socket: import('node:tls').TLSSocket })._socket;
      resolvePromise({ opened: true, authorized: socket.authorized });
      ws.close();
    });
    ws.on('unexpected-response', (_req, res) => {
      resolvePromise({ opened: false, status: res.statusCode ?? 0 });
      res.resume();
      ws.terminate();
    });
    ws.on('error', reject);
  });
}

describe('security profile 3 over a real mutual TLS handshake', () => {
  it('accepts a station with a valid client certificate from the configured CA', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-VALID', valid);

    expect(result).toEqual({ opened: true, authorized: true });
    expect(failures).toEqual([]);
  });

  it('refuses a station that presents no client certificate', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-NONE');

    expect(result.opened).toBe(false);
    expect(failures.map((f) => f.reason)).toEqual(['No client certificate presented']);
  });

  it('refuses an expired client certificate from the configured CA', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-EXPIRED', expired);

    expect(result.opened).toBe(false);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      reason: 'Client certificate rejected',
      error: 'CERT_HAS_EXPIRED',
    });
  });

  it('refuses a client certificate from a CA the server does not trust', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-FOREIGN', foreign);

    expect(result.opened).toBe(false);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      reason: 'Client certificate rejected',
      error: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    });
  });

  it('refuses the valid certificate when no client CA is configured', async () => {
    const port = await startTlsServer(null);

    const result = await connect(port, 'TLS-NO-CA', valid);

    expect(result.opened).toBe(false);
    expect(failures.map((f) => f.reason)).toEqual([
      'No charger certificate authority is trusted (none stored in the CSMS, OCPP_TLS_CA not set)',
    ]);
  });
});

describe('security profile 3 binds the certificate to its station (review OO-I1)', () => {
  it('refuses a CA-trusted certificate registered to another station', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-OTHER', valid);

    expect(result.opened).toBe(false);
    expect(failures.map((f) => f.reason)).toEqual([
      'Client certificate serial not registered for this station',
    ]);
  });

  it('refuses a certificate whose serial is registered but whose fingerprint differs', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-TWIN', valid);

    expect(result.opened).toBe(false);
    expect(failures.map((f) => f.reason)).toEqual([
      'Client certificate serial not registered for this station',
    ]);
  });
});

describe('security profile 3 members of a Local Controller (LC.083, plan 8.2, I10)', () => {
  it('accepts a member relayed with its controller certificate', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-MEMBER', lcCert);

    expect(result).toEqual({ opened: true, authorized: true });
    expect(failures).toEqual([]);
  });

  it('refuses the controller certificate for a station that is no member', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-NONMEMBER', lcCert);

    expect(result.opened).toBe(false);
    expect(failures.map((f) => f.reason)).toEqual([
      'Client certificate serial not registered for this station',
    ]);
  });

  it('refuses a member whose controller certificate is no longer active', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-MEMBER-REVOKED', lcCert);

    expect(result.opened).toBe(false);
  });

  it('refuses another station certificate on a member connection', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-MEMBER', otherOwner);

    expect(result.opened).toBe(false);
  });
});

describe('security profile 2 on the TLS port (review OO-I1)', () => {
  const basic = (password: string): Record<string, string> => ({
    authorization: `Basic ${Buffer.from(`TLS-SP2:${password}`).toString('base64')}`,
  });

  it('accepts a profile 2 station with its password and no client certificate', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-SP2', undefined, basic(SP2_PASSWORD));

    expect(result).toEqual({ opened: true, authorized: true });
    expect(failures).toEqual([]);
  });

  it('refuses a profile 2 station without a password', async () => {
    const port = await startTlsServer();

    const result = await connect(port, 'TLS-SP2');

    expect(result.opened).toBe(false);
    expect(failures.map((f) => f.reason)).toEqual(['Missing credentials']);
  });
});

type TlsResult =
  | { ok: true; protocol: string | null; cipher: string }
  | { ok: false; error: string };

/** A bare TLS handshake with the listener: the protocol and suite it agreed, or the error. */
function tlsHandshake(port: number, options: tls.ConnectionOptions): Promise<TlsResult> {
  return new Promise((resolvePromise) => {
    const socket = tls.connect({
      host: '127.0.0.1',
      port,
      servername: 'localhost',
      ca,
      ...options,
    });
    socket.once('secureConnect', () => {
      resolvePromise({
        ok: true,
        protocol: socket.getProtocol(),
        cipher: socket.getCipher().standardName,
      });
      socket.destroy();
    });
    socket.once('error', (err) => {
      resolvePromise({ ok: false, error: err.message });
      socket.destroy();
    });
  });
}

describe('OCPP TLS protocol and cipher policy (review OO-L1)', () => {
  it('negotiates TLS 1.3 with a current client', async () => {
    const port = await startTlsServer();

    const result = await tlsHandshake(port, {});

    expect(result).toMatchObject({ ok: true, protocol: 'TLSv1.3' });
  });

  it('refuses TLS 1.1 even when the runtime default allows it', async () => {
    const defaultMin = tls.DEFAULT_MIN_VERSION;
    tls.DEFAULT_MIN_VERSION = 'TLSv1';
    try {
      const port = await startTlsServer();
      const result = await tlsHandshake(port, {
        minVersion: 'TLSv1.1',
        maxVersion: 'TLSv1.1',
        ciphers: 'DEFAULT@SECLEVEL=0',
      });
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error).toMatch(/protocol version/i);
      expect(httpsOptions.last).toMatchObject({
        minVersion: 'TLSv1.2',
        ciphers: OCPP_TLS_CIPHERS,
        honorCipherOrder: true,
      });
    } finally {
      tls.DEFAULT_MIN_VERSION = defaultMin;
    }
  });

  it('accepts each OCPP required suite with TLS 1.2 (A00.FR.318)', async () => {
    const required: Array<[Leaf, string, string]> = [
      [server, 'ECDHE-ECDSA-AES128-GCM-SHA256', 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256'],
      [server, 'ECDHE-ECDSA-AES256-GCM-SHA384', 'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384'],
      [rsaServer, 'AES128-GCM-SHA256', 'TLS_RSA_WITH_AES_128_GCM_SHA256'],
      [rsaServer, 'AES256-GCM-SHA384', 'TLS_RSA_WITH_AES_256_GCM_SHA384'],
      [rsaServer, 'ECDHE-RSA-AES128-GCM-SHA256', 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256'],
    ];
    for (const [leaf, offered, standardName] of required) {
      const port = await startTlsServer('test-ca', leaf);
      const result = await tlsHandshake(port, { maxVersion: 'TLSv1.2', ciphers: offered });
      expect(result, offered).toEqual({ ok: true, protocol: 'TLSv1.2', cipher: standardName });
      await ocppServer?.stop();
      ocppServer = null;
    }
  });

  it('refuses a client that offers only CBC suites with a SHA-1 MAC', async () => {
    const refused: Array<[Leaf, string]> = [
      [server, 'ECDHE-ECDSA-AES128-SHA'],
      [server, 'ECDHE-ECDSA-AES256-SHA'],
      [rsaServer, 'AES128-SHA'],
      [rsaServer, 'AES256-SHA'],
      [rsaServer, 'ECDHE-RSA-AES128-SHA'],
    ];
    for (const [leaf, offered] of refused) {
      const port = await startTlsServer('test-ca', leaf);
      const result = await tlsHandshake(port, { maxVersion: 'TLSv1.2', ciphers: offered });
      expect(result.ok, offered).toBe(false);
      await ocppServer?.stop();
      ocppServer = null;
    }
  });
});
