// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Security profile 3 over a real TLS handshake: OcppServer listens with a test
// PKI made at test time (a CA, a server certificate and client certificates)
// and a station connects with wss://. No socket is mocked, so the Node TLS
// stack itself decides socket.authorized and getPeerCertificate(), the values
// authenticate.ts reads. A Node upgrade that changes certificate verification
// fails here.

// @peculiar/x509 resolves its services through tsyringe, which needs the polyfill first.
import 'reflect-metadata';
import { X509Certificate } from 'node:crypto';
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
    getDataPlanValues: (plan: keyof typeof DATA_PLAN_DEFAULTS) =>
      Promise.resolve(DATA_PLAN_DEFAULTS[plan]),
    readStationDataPlans: () => Promise.resolve(new Map()),
  };
});

import { OcppServer } from '../server/ocpp-server.js';

const webcrypto = globalThis.crypto;
x509.cryptoProvider.set(webcrypto);

const EC = { name: 'ECDSA', namedCurve: 'P-256' } as const;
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

async function newKeys(): Promise<CryptoKeyPair> {
  return await webcrypto.subtle.generateKey(EC, true, ['sign', 'verify']);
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

/** A leaf certificate signed by `issuer`, valid from `notBefore` to `notAfter`. */
async function leafCert(
  issuer: Issuer,
  cn: string,
  notBefore: Date,
  notAfter: Date,
  extensions: x509.Extension[],
): Promise<Leaf> {
  const keys = await newKeys();
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: randomSerial(),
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
let valid: Leaf;
let expired: Leaf;
let foreign: Leaf;

// The test CA issues the server certificate, a valid and an expired client
// certificate; a second CA the server does not trust issues the foreign one.
beforeAll(async () => {
  const now = Date.now();
  const testCa = await newCa('CN=EVtivity TLS Test CA');
  ca = testCa.cert;
  server = await leafCert(
    testCa.issuer,
    'localhost',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    [
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([
        { type: 'dns', value: 'localhost' },
        { type: 'ip', value: '127.0.0.1' },
      ]),
    ],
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
  const foreignCa = await newCa('CN=Foreign Test CA');
  foreign = await leafCert(
    foreignCa.issuer,
    'SP3 Foreign Client',
    new Date(now - DAY_MS),
    new Date(now + 30 * DAY_MS),
    CLIENT_AUTH,
  );
});

/** Station id to its database id; every one runs security profile 3. */
const STATIONS: Record<string, string> = {
  'TLS-VALID': 'sta_tls_valid',
  'TLS-NONE': 'sta_tls_none',
  'TLS-EXPIRED': 'sta_tls_expired',
  'TLS-FOREIGN': 'sta_tls_foreign',
  'TLS-NO-CA': 'sta_tls_no_ca',
};

/** The metadata of the connection_logs rows the server wrote in the current test. */
const failures: Array<{ reason: string; error?: string }> = [];

// Tagged-template stand-in for postgres.js. The station lookup answers an SP3
// station; the certificate lookup registers every client certificate (the valid,
// the expired and the foreign one) for every station, so only the TLS chain
// check can refuse the expired and the foreign one.
function createSql(): postgres.Sql {
  const sql = async (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = strings.join('?');
    if (text.includes('FROM charging_stations') && text.includes('basic_auth_password_hash')) {
      const id = STATIONS[values[0] as string];
      return id == null
        ? []
        : [
            {
              id,
              security_profile: 3,
              pending_security_profile: null,
              basic_auth_password_hash: null,
              availability: 'available',
              onboarding_status: 'accepted',
            },
          ];
    }
    if (text.includes('FROM station_certificates')) {
      const serial = values[1] as string;
      return [valid.cert, expired.cert, foreign.cert]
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
  return Object.assign(sql, {
    json: (value: unknown) => value,
    options: { max: 20 },
  }) as unknown as postgres.Sql;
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

/** Starts the server with TLS (the test CA as client CA, none for null) and returns the wss:// port. */
async function startTlsServer(clientCa: 'test-ca' | null = 'test-ca'): Promise<number> {
  const port = nextPort++;
  const tlsPort = nextPort++;
  const srv = new OcppServer({ sql: createSql() });
  ocppServer = srv;
  await srv.start({
    port,
    host: '127.0.0.1',
    tls: {
      cert: server.cert,
      key: server.key,
      ca: clientCa == null ? undefined : ca,
      port: tlsPort,
    },
  });
  return tlsPort;
}

type Handshake = { opened: true; authorized: boolean } | { opened: false; status: number };

function connect(port: number, stationId: string, client?: Leaf): Promise<Handshake> {
  return new Promise((resolvePromise, reject) => {
    const ws = new WebSocket(`wss://localhost:${String(port)}/${stationId}`, ['ocpp2.1'], {
      ca,
      ...(client != null ? { cert: client.cert, key: client.key } : {}),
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
    expect(failures.map((f) => f.reason)).toEqual(['No client CA configured (OCPP_TLS_CA)']);
  });
});
