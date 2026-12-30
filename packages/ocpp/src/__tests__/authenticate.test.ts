// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import 'reflect-metadata';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { webcrypto, X509Certificate } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';

vi.mock('argon2', async (importActual) => {
  const actual = await importActual<typeof import('argon2')>();
  return {
    ...actual,
    verify: vi.fn(actual.verify),
  };
});

const { mockWriteAudit, mockGetRegistrationPolicy, mockIsLocalControllerEnabled } = vi.hoisted(
  () => ({
    mockWriteAudit: vi.fn(),
    mockGetRegistrationPolicy: vi.fn(),
    mockIsLocalControllerEnabled: vi.fn(),
  }),
);
vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  writeAudit: mockWriteAudit,
  getRegistrationPolicy: mockGetRegistrationPolicy,
  isLocalControllerEnabled: mockIsLocalControllerEnabled,
}));

import { hash, verify } from 'argon2';
import { STATION_PASSWORD_HASH_OPTIONS } from '@evtivity/lib';
import {
  authenticateConnection,
  extractStationId,
  parseBasicCredentials,
  rejectionFor,
  RETRY_AFTER_BASE_SECONDS,
  RETRY_AFTER_JITTER_SECONDS,
  serviceUnavailable,
} from '../server/middleware/authenticate.js';
import { flushConnectionFailureLogs } from '../server/middleware/connection-log.js';
import {
  StationAuthBackoff,
  StationAuthCache,
  StationPasswordVerifier,
} from '../server/middleware/station-password-verifier.js';

const verifyMock = verify as unknown as ReturnType<typeof vi.fn>;

function createMockLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    trace: vi.fn(),
    child: vi.fn().mockReturnThis(),
    level: 'debug',
    silent: vi.fn(),
    isLevelEnabled: vi.fn().mockReturnValue(true),
  } as unknown as Parameters<typeof authenticateConnection>[1];
}

function createMockRequest(url: string, authHeader?: string, encrypted = false): IncomingMessage {
  const socket = {
    remoteAddress: '127.0.0.1',
    encrypted,
  } as unknown as Socket;

  const req = {
    url,
    headers: {} as Record<string, string>,
    socket,
  } as unknown as IncomingMessage;

  if (authHeader != null) {
    req.headers['authorization'] = authHeader;
  }

  return req;
}

function createMockTlsRequest(
  url: string,
  options: {
    authorized: boolean;
    hasCert: boolean;
    authorizationError?: string;
    cn?: string;
    authHeader?: string;
    serialNumber?: string;
    fingerprint256?: string;
  },
): IncomingMessage {
  const peerCert = options.hasCert
    ? {
        subject: { CN: options.cn ?? 'Test Client' },
        issuer: { CN: 'Test CA' },
        serialNumber: options.serialNumber ?? 'ABCDEF0123456789',
        fingerprint256: options.fingerprint256 ?? stationCertFingerprint,
      }
    : {};

  const socket = {
    remoteAddress: '127.0.0.1',
    encrypted: true,
    authorized: options.authorized,
    authorizationError: options.authorizationError,
    getPeerCertificate: vi.fn().mockReturnValue(peerCert),
  };

  const req = {
    url,
    headers: {} as Record<string, string>,
    socket,
  } as unknown as IncomingMessage;

  if (options.authHeader != null) {
    req.headers['authorization'] = options.authHeader;
  }

  return req;
}

// The registered station certificate of the SP3 tests: the peer
// certificate must be this exact certificate, not only its serial number.
x509.cryptoProvider.set(webcrypto as unknown as Crypto);
let stationCertPem = '';
let stationCertFingerprint = '';
beforeAll(async () => {
  const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const keys = (await webcrypto.subtle.generateKey(alg, true, ['sign', 'verify'])) as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: 'abcdef0123456789',
    name: 'CN=SP3-REG',
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 86_400_000),
    keys,
    signingAlgorithm: alg,
  });
  stationCertPem = cert.toString('pem');
  stationCertFingerprint = new X509Certificate(stationCertPem).fingerprint256;
});

function createMockSql(rows: unknown[]) {
  const sql = vi.fn().mockResolvedValue(rows);
  // Mock the tagged template literal interface
  return new Proxy(sql, {
    apply() {
      return Promise.resolve(rows) as unknown;
    },
    get(target, prop) {
      if (prop === 'then') return undefined; // not a promise
      return target[prop as keyof typeof target];
    },
  }) as unknown as Parameters<typeof authenticateConnection>[2];
}

interface QueueSqlOptions {
  // Resolved value per tagged-template invocation, in call order.
  results: unknown[][];
  // When true, sql.json throws and INSERTs (which use sql.json) reject,
  // exercising the logAuthEvent best-effort catch block.
  failJson?: boolean;
}

/**
 * SQL mock that returns a different result set per invocation so we can
 * exercise the SP3 station-lookup-then-certificate-lookup sequence and the
 * connection_logs INSERT path independently. Calls beyond the supplied list
 * resolve to [].
 */
function createQueuedSql(opts: QueueSqlOptions) {
  const queue = [...opts.results];
  const calls: { json: number; query: number } = { json: 0, query: 0 };
  const sql = vi.fn();
  const json = vi.fn((value: unknown) => {
    calls.json++;
    if (opts.failJson === true) {
      throw new Error('sql.json failed');
    }
    return value;
  });
  const proxy = new Proxy(sql, {
    apply() {
      calls.query++;
      const next = queue.shift() ?? [];
      return Promise.resolve(next) as unknown;
    },
    get(target, prop) {
      if (prop === 'then') return undefined;
      if (prop === 'json') return json;
      if (prop === '__calls') return calls;
      return target[prop as keyof typeof target];
    },
  });
  return proxy as unknown as Parameters<typeof authenticateConnection>[2];
}

describe('extractStationId', () => {
  it('extracts station ID from valid URL', () => {
    expect(extractStationId('/STATION-001')).toBe('STATION-001');
  });

  it('returns null for missing URL', () => {
    expect(extractStationId(undefined)).toBeNull();
  });

  it('returns null for nested path', () => {
    expect(extractStationId('/ocpp/STATION-001')).toBeNull();
  });

  it('accepts every OCPP identifierString character', () => {
    expect(extractStationId('/CS*01=a+b|c@site.x:1_2-3')).toBe('CS*01=a+b|c@site.x:1_2-3');
  });

  it('percent-decodes the path segment', () => {
    expect(extractStationId('/CS%7C01%40site')).toBe('CS|01@site');
    expect(extractStationId('/CS%2D01')).toBe('CS-01');
  });

  it('rejects characters outside the identifierString set, also when encoded', () => {
    expect(extractStationId('/CS 01')).toBeNull();
    expect(extractStationId('/CS%2001')).toBeNull();
    expect(extractStationId('/CS%2F01')).toBeNull();
    expect(extractStationId('/CS#01')).toBeNull();
  });

  it('rejects a malformed percent-encoding, a query string and an empty or long id', () => {
    expect(extractStationId('/CS%E0%A4%A')).toBeNull();
    expect(extractStationId('/CS-01?x=1')).toBeNull();
    expect(extractStationId('/')).toBeNull();
    expect(extractStationId('/' + 'A'.repeat(129))).toBeNull();
    expect(extractStationId('/' + 'A'.repeat(128))).toBe('A'.repeat(128));
  });
});

describe('authenticateConnection', () => {
  let logger: ReturnType<typeof createMockLogger>;

  beforeEach(() => {
    logger = createMockLogger();
  });

  it('rejects missing station ID', async () => {
    const req = createMockRequest('/nested/path');
    const result = await authenticateConnection(req, logger, null);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Missing station ID in URL');
  });

  it('accepts connection without DB (permissive mode)', async () => {
    const req = createMockRequest('/TEST-01');
    const result = await authenticateConnection(req, logger, null);
    expect(result.authenticated).toBe(true);
    expect(result.stationId).toBe('TEST-01');
    expect(result.stationDbId).toBeNull();
  });

  it('rejects unknown station', async () => {
    const sql = createMockSql([]);
    const req = createMockRequest('/UNKNOWN');
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Unknown station');
    expect(result.failure).toBe('unknown_station');
  });

  it('rejects blocked station', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-blocked',
        security_profile: 0,
        basic_auth_password_hash: null,
        onboarding_status: 'blocked',
      },
    ]);
    const req = createMockRequest('/BLOCKED-STATION');
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.stationDbId).toBe('db-id-blocked');
    expect(result.error).toBe('Station is blocked');
  });

  it("refuses a Local Controller's own connection while Local Controllers are off (AUTH-I3)", async () => {
    const row = {
      id: 'db-id-lc',
      security_profile: 0,
      basic_auth_password_hash: null,
      onboarding_status: 'accepted',
      kind: 'local_controller',
    };
    mockIsLocalControllerEnabled.mockResolvedValueOnce(false);
    const off = await authenticateConnection(
      createMockRequest('/LC-1'),
      logger,
      createMockSql([row]),
    );
    expect(off.authenticated).toBe(false);
    expect(off.failure).toBe('local_controller_disabled');
    expect(rejectionFor(off).status).toBe(403);

    mockIsLocalControllerEnabled.mockResolvedValueOnce(true);
    const on = await authenticateConnection(
      createMockRequest('/LC-1'),
      logger,
      createMockSql([row]),
    );
    expect(on.authenticated).toBe(true);
    expect(on.localController).toBe(true);
  });

  it('accepts pending station', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-pending',
        security_profile: 0,
        basic_auth_password_hash: null,
        onboarding_status: 'pending',
      },
    ]);
    mockGetRegistrationPolicy.mockResolvedValueOnce('approval-required');
    const req = createMockRequest('/PENDING-STATION');
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(true);
    expect(result.stationDbId).toBe('db-id-pending');
    expect(result.onboardingStatus).toBe('pending');
    expect(result.awaitingApproval).toBe(true);
  });

  it('does not mark a pending station awaiting approval under open registration', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-pending-open',
        security_profile: 0,
        basic_auth_password_hash: null,
        onboarding_status: 'pending',
      },
    ]);
    mockGetRegistrationPolicy.mockResolvedValueOnce('open');
    const result = await authenticateConnection(createMockRequest('/PENDING-OPEN'), logger, sql);
    expect(result.authenticated).toBe(true);
    expect(result.awaitingApproval).toBe(false);
  });

  it('never reads the registration policy for an accepted station', async () => {
    mockGetRegistrationPolicy.mockClear();
    const sql = createMockSql([
      {
        id: 'db-id-accepted',
        security_profile: 0,
        basic_auth_password_hash: null,
        onboarding_status: 'accepted',
      },
    ]);
    const result = await authenticateConnection(
      createMockRequest('/ACCEPTED-STATION'),
      logger,
      sql,
    );
    expect(result.awaitingApproval).toBe(false);
    expect(result.onboardingStatus).toBe('accepted');
    expect(mockGetRegistrationPolicy).not.toHaveBeenCalled();
  });

  it('accepts SP0 station without credentials', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-1',
        security_profile: 0,
        basic_auth_password_hash: null,
        onboarding_status: 'accepted',
      },
    ]);
    const req = createMockRequest('/SP0-STATION');
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(true);
    expect(result.stationDbId).toBe('db-id-1');
  });

  it('rejects SP1 station without credentials', async () => {
    const passwordHash = await hash('testpass');
    const sql = createMockSql([
      {
        id: 'db-id-2',
        security_profile: 1,
        basic_auth_password_hash: passwordHash,
        onboarding_status: 'accepted',
      },
    ]);
    const req = createMockRequest('/SP1-STATION');
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Basic auth credentials required');
    expect(result.failure).toBe('credentials');
  });

  it('rejects SP1 station with wrong password', async () => {
    const passwordHash = await hash('correctpass');
    const sql = createMockSql([
      {
        id: 'db-id-3',
        security_profile: 1,
        basic_auth_password_hash: passwordHash,
        onboarding_status: 'accepted',
      },
    ]);
    const authHeader = 'Basic ' + Buffer.from('SP1-STATION:wrongpass').toString('base64');
    const req = createMockRequest('/SP1-STATION', authHeader);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Invalid credentials');
  });

  it('accepts the Basic scheme in any case (RFC 9110)', async () => {
    const passwordHash = await hash('correctpass');
    for (const scheme of ['basic', 'BASIC']) {
      const sql = createMockSql([
        {
          id: 'db-id-scheme',
          security_profile: 1,
          basic_auth_password_hash: passwordHash,
          onboarding_status: 'accepted',
        },
      ]);
      const authHeader = `${scheme} ${Buffer.from('SP1-SCHEME:correctpass').toString('base64')}`;
      const result = await authenticateConnection(
        createMockRequest('/SP1-SCHEME', authHeader),
        logger,
        sql,
      );
      expect(result.authenticated).toBe(true);
    }
    expect(parseBasicCredentials(`bAsIc ${Buffer.from('a:b').toString('base64')}`)).toEqual({
      username: 'a',
      password: 'b',
    });
  });

  it('accepts SP1 station with correct password', async () => {
    const passwordHash = await hash('correctpass');
    const sql = createMockSql([
      {
        id: 'db-id-4',
        security_profile: 1,
        basic_auth_password_hash: passwordHash,
        onboarding_status: 'accepted',
      },
    ]);
    const authHeader = 'Basic ' + Buffer.from('SP1-STATION:correctpass').toString('base64');
    const req = createMockRequest('/SP1-STATION', authHeader);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(true);
    expect(result.stationDbId).toBe('db-id-4');
  });

  it('rejects SP1 station when Basic auth username does not equal ChargingStationId', async () => {
    const passwordHash = await hash('correctpass');
    const sql = createMockSql([
      {
        id: 'db-id-4b',
        security_profile: 1,
        basic_auth_password_hash: passwordHash,
        onboarding_status: 'accepted',
      },
    ]);
    const authHeader = 'Basic ' + Buffer.from('OTHER-STATION:correctpass').toString('base64');
    const req = createMockRequest('/SP1-STATION', authHeader);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Username must equal the ChargingStationId');
  });

  it('rejects SP2 station on non-TLS connection', async () => {
    const passwordHash = await hash('testpass');
    const sql = createMockSql([
      {
        id: 'db-id-5',
        security_profile: 2,
        basic_auth_password_hash: passwordHash,
        onboarding_status: 'accepted',
      },
    ]);
    const authHeader = 'Basic ' + Buffer.from('station:testpass').toString('base64');
    const req = createMockRequest('/SP2-STATION', authHeader, false);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Security Profile 2 requires TLS');
    expect(result.failure).toBe('tls_required');
  });

  it('accepts SP2 station when a trusted load balancer ended TLS', async () => {
    const passwordHash = await hash('testpass');
    const sql = createMockSql([
      {
        id: 'db-id-5b',
        security_profile: 2,
        basic_auth_password_hash: passwordHash,
        onboarding_status: 'accepted',
      },
    ]);
    const authHeader = 'Basic ' + Buffer.from('SP2-STATION:testpass').toString('base64');
    const req = createMockRequest('/SP2-STATION', authHeader, false);
    const result = await authenticateConnection(req, logger, sql, null, true);
    expect(result.authenticated).toBe(true);
  });

  it('still requires TLS on the socket for SP3 behind a load balancer', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-5c',
        security_profile: 3,
        basic_auth_password_hash: null,
        onboarding_status: 'accepted',
      },
    ]);
    const req = createMockRequest('/SP3-STATION', undefined, false);
    const result = await authenticateConnection(req, logger, sql, null, true);
    expect(result.authenticated).toBe(false);
    expect(result.failure).toBe('tls_required');
  });

  it('rejects SP1 station with no password configured', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-6',
        security_profile: 1,
        basic_auth_password_hash: null,
        onboarding_status: 'accepted',
      },
    ]);
    const authHeader = 'Basic ' + Buffer.from('SP1-NO-PASS:somepass').toString('base64');
    const req = createMockRequest('/SP1-NO-PASS', authHeader);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('No password configured for station');
  });

  it('rejects invalid auth scheme', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-7',
        security_profile: 1,
        basic_auth_password_hash: 'somehash',
        onboarding_status: 'accepted',
      },
    ]);
    const req = createMockRequest('/SP1-STATION', 'Bearer token123');
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Invalid auth scheme');
  });

  // SP3 tests
  it('accepts SP3 station with valid client certificate', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-sp3',
        security_profile: 3,
        basic_auth_password_hash: null,
        onboarding_status: 'accepted',
        certificate: stationCertPem,
      },
    ]);
    const req = createMockTlsRequest('/SP3-STATION', {
      authorized: true,
      hasCert: true,
      cn: 'SP3-STATION',
    });
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(true);
    expect(result.stationDbId).toBe('db-id-sp3');
  });

  it('rejects SP3 station without client certificate', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-sp3-2',
        security_profile: 3,
        basic_auth_password_hash: null,
        onboarding_status: 'accepted',
      },
    ]);
    const req = createMockTlsRequest('/SP3-NO-CERT', {
      authorized: false,
      hasCert: false,
    });
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Client certificate required for SP3');
  });

  it('rejects SP3 station with untrusted certificate', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-sp3-3',
        security_profile: 3,
        basic_auth_password_hash: null,
        onboarding_status: 'accepted',
      },
    ]);
    const req = createMockTlsRequest('/SP3-UNTRUSTED', {
      authorized: false,
      hasCert: true,
      authorizationError: 'SELF_SIGNED_CERT_IN_CHAIN',
    });
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Client certificate not trusted');
  });

  it('rejects SP3 station on non-TLS connection', async () => {
    const sql = createMockSql([
      {
        id: 'db-id-sp3-4',
        security_profile: 3,
        basic_auth_password_hash: null,
        onboarding_status: 'accepted',
      },
    ]);
    const req = createMockRequest('/SP3-NO-TLS', undefined, false);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('SP3 requires TLS');
  });

  it('rejects SP3 station whose certificate has no serial number', async () => {
    const station = {
      id: 'db-id-sp3-noserial',
      security_profile: 3,
      basic_auth_password_hash: null,
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({ results: [[station]] });
    const req = createMockTlsRequest('/SP3-NO-SERIAL', {
      authorized: true,
      hasCert: true,
      cn: 'SP3-NO-SERIAL',
    });
    // Strip the serialNumber from the cert returned by getPeerCertificate.
    const sock = req.socket as unknown as {
      getPeerCertificate: () => Record<string, unknown>;
    };
    const cert = sock.getPeerCertificate();
    delete cert['serialNumber'];
    (sock.getPeerCertificate as ReturnType<typeof vi.fn>) = vi.fn().mockReturnValue(cert);

    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.stationDbId).toBe('db-id-sp3-noserial');
    expect(result.error).toBe('Client certificate missing serial number');
  });

  it('rejects SP3 station whose certificate serial is an empty string', async () => {
    const station = {
      id: 'db-id-sp3-emptyserial',
      security_profile: 3,
      basic_auth_password_hash: null,
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({ results: [[station]] });
    const req = createMockTlsRequest('/SP3-EMPTY-SERIAL', {
      authorized: true,
      hasCert: true,
      cn: 'SP3-EMPTY-SERIAL',
      serialNumber: '',
    });
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Client certificate missing serial number');
  });

  it('rejects SP3 station whose certificate serial is not registered for it', async () => {
    const station = {
      id: 'db-id-sp3-unreg',
      security_profile: 3,
      basic_auth_password_hash: null,
      onboarding_status: 'accepted',
    };
    // First query: station lookup -> the station. Second query: certificate
    // serial lookup -> empty (serial not registered for this station).
    const sql = createQueuedSql({ results: [[station], []] });
    const req = createMockTlsRequest('/SP3-UNREG', {
      authorized: true,
      hasCert: true,
      cn: 'SP3-UNREG',
      serialNumber: 'DEADBEEF01',
    });
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.stationDbId).toBe('db-id-sp3-unreg');
    expect(result.error).toBe('Client certificate not registered for this station');
  });

  it('accepts SP3 station whose certificate serial is registered', async () => {
    const station = {
      id: 'db-id-sp3-reg',
      security_profile: 3,
      basic_auth_password_hash: null,
      onboarding_status: 'accepted',
    };
    // Station lookup, then certificate lookup returns a matching row.
    const sql = createQueuedSql({
      results: [[station], [{ id: 'cert-1', certificate: stationCertPem }]],
    });
    const req = createMockTlsRequest('/SP3-REG', {
      authorized: true,
      hasCert: true,
      cn: 'SP3-REG',
      serialNumber: 'ABCDEF0123456789',
    });
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(true);
    expect(result.stationDbId).toBe('db-id-sp3-reg');
  });

  it('refuses another certificate with the registered serial', async () => {
    const station = {
      id: 'db-id-sp3-same-serial',
      security_profile: 3,
      basic_auth_password_hash: null,
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({
      results: [[station], [{ id: 'cert-1', certificate: stationCertPem }]],
    });
    // Same serial, issued by another trusted CA: another fingerprint.
    const req = createMockTlsRequest('/SP3-REG', {
      authorized: true,
      hasCert: true,
      cn: 'SP3-REG',
      serialNumber: 'ABCDEF0123456789',
      fingerprint256:
        '00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF',
    });
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.failure).toBe('client_certificate');
  });

  it('refuses SP3 when no client CA is configured', async () => {
    const station = {
      id: 'db-id-sp3-no-ca',
      security_profile: 3,
      basic_auth_password_hash: null,
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({
      results: [[station], [{ id: 'cert-1', certificate: stationCertPem }]],
    });
    const req = createMockTlsRequest('/SP3-REG', {
      authorized: true,
      hasCert: true,
      cn: 'SP3-REG',
      serialNumber: 'ABCDEF0123456789',
    });
    const result = await authenticateConnection(
      req,
      logger,
      sql,
      '127.0.0.1',
      true,
      undefined,
      false,
    );
    expect(result.authenticated).toBe(false);
    expect(result.failure).toBe('client_certificate');
    expect(result.error).toMatch(/OCPP_TLS_CA/);
  });

  it('accepts SP2 station on TLS connection with valid Basic auth', async () => {
    const passwordHash = await hash('sp2pass');
    const station = {
      id: 'db-id-sp2-ok',
      security_profile: 2,
      basic_auth_password_hash: passwordHash,
      onboarding_status: 'accepted',
    };
    // The second one: its password is confirmed under the lock.
    const sql = createQueuedSql({ results: [[station], [station]] });
    const authHeader = 'Basic ' + Buffer.from('SP2-OK:sp2pass').toString('base64');
    const req = createMockTlsRequest('/SP2-OK', {
      authorized: true,
      hasCert: false,
      authHeader,
    });
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(true);
    expect(result.stationDbId).toBe('db-id-sp2-ok');
  });

  it('returns authentication error when argon2 verify throws an Error', async () => {
    // A malformed password hash makes argon2.verify reject, exercising the
    // catch block that returns the generic "Authentication error".
    const station = {
      id: 'db-id-verify-throw',
      security_profile: 1,
      basic_auth_password_hash: 'not-a-valid-argon2-hash',
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({ results: [[station]] });
    const authHeader = 'Basic ' + Buffer.from('VERIFY-THROW:anything').toString('base64');
    const req = createMockRequest('/VERIFY-THROW', authHeader);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.stationDbId).toBe('db-id-verify-throw');
    expect(result.error).toBe('Authentication error');
    expect(logger.error).toHaveBeenCalled();
  });

  it('returns authentication error when argon2 verify rejects with a non-Error', async () => {
    verifyMock.mockRejectedValueOnce('string failure');
    const station = {
      id: 'db-id-verify-nonerror',
      security_profile: 1,
      basic_auth_password_hash: await hash('correct'),
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({ results: [[station]] });
    const authHeader = 'Basic ' + Buffer.from('VERIFY-NONERR:correct').toString('base64');
    const req = createMockRequest('/VERIFY-NONERR', authHeader);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Authentication error');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'string failure' }),
      'Password verification error',
    );
  });

  it('rejects connection and surfaces no DB in production mode', async () => {
    const prev = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    try {
      const req = createMockRequest('/PROD-NO-DB');
      const result = await authenticateConnection(req, logger, null);
      expect(result.authenticated).toBe(false);
      expect(result.error).toBe('Database unavailable');
      expect(result.stationId).toBe('PROD-NO-DB');
      expect(logger.error).toHaveBeenCalled();
    } finally {
      process.env['NODE_ENV'] = prev;
    }
  });

  it('treats a no-colon Basic auth header as username-only with empty password', async () => {
    // When the decoded credential has no colon, username is the whole string
    // and password is empty. With username !== stationId this rejects on the
    // identity check, covering the no-colon ternary branch.
    const station = {
      id: 'db-id-no-colon',
      security_profile: 1,
      basic_auth_password_hash: await hash('whatever'),
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({ results: [[station]] });
    const authHeader = 'Basic ' + Buffer.from('NO-COLON-CRED').toString('base64');
    const req = createMockRequest('/NO-COLON', authHeader);
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Username must equal the ChargingStationId');
  });

  it('handles a missing remote address when logging an auth failure', async () => {
    const station = {
      id: 'db-id-no-addr',
      security_profile: 1,
      basic_auth_password_hash: await hash('x'),
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({ results: [[station]] });
    const req = createMockRequest('/NO-ADDR');
    // Force the socket to report no remote address so the `?? null` fallback on
    // remoteAddress is exercised.
    (req.socket as unknown as { remoteAddress: string | undefined }).remoteAddress = undefined;
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Basic auth credentials required');
  });

  it('continues past a connection_logs INSERT failure and still rejects', async () => {
    // SP1 station missing credentials triggers a logAuthEvent INSERT. When the
    // INSERT (via sql.json) throws, the auth flow must still return its
    // rejection rather than propagating the logging failure.
    const station = {
      id: 'db-id-log-fail',
      security_profile: 1,
      basic_auth_password_hash: await hash('x'),
      onboarding_status: 'accepted',
    };
    const sql = createQueuedSql({ results: [[station]], failJson: true });
    const req = createMockRequest('/LOG-FAIL');
    const result = await authenticateConnection(req, logger, sql);
    expect(result.authenticated).toBe(false);
    expect(result.error).toBe('Basic auth credentials required');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'auth_failed', stationDbId: 'db-id-log-fail' }),
      'Failed to write connection_logs row',
    );
  });
});

describe('failed connection logs and pending profiles', () => {
  const logger = createMockLogger();
  /** A sql stand-in that records each statement and answers the station lookup. */
  function recordingSql(station: Record<string, unknown>) {
    const statements: { text: string; values: unknown[] }[] = [];
    const sql = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
      const text = strings.join('?');
      statements.push({ text, values });
      if (text.includes('FROM charging_stations')) return Promise.resolve([station]);
      if (text.includes('INSERT INTO connection_logs')) return Promise.resolve([{ id: 41 }]);
      return Promise.resolve([]);
    };
    return {
      statements,
      sql: Object.assign(sql, { json: (v: unknown) => v }) as unknown as Parameters<
        typeof authenticateConnection
      >[2],
    };
  }

  it('writes one auth_failed row per station and reason a minute, with the count', async () => {
    const { sql, statements } = recordingSql({
      id: 'db-id-flood',
      security_profile: 1,
      basic_auth_password_hash: await hash('x'),
      onboarding_status: 'accepted',
    });
    for (let i = 0; i < 50; i++) {
      await authenticateConnection(createMockRequest('/FLOOD'), logger, sql);
    }
    const inserts = statements.filter((s) => s.text.includes('INSERT INTO connection_logs'));
    expect(inserts).toHaveLength(1);
    await flushConnectionFailureLogs();
    const updates = statements.filter((s) => s.text.includes('UPDATE connection_logs'));
    expect(updates).toHaveLength(1);
    expect(updates[0]?.values).toContainEqual(expect.objectContaining({ count: 50 }));
  });

  it('keeps every remote address of an aggregated row, bounded', async () => {
    const { sql, statements } = recordingSql({
      id: 'db-id-flood-ips',
      security_profile: 1,
      basic_auth_password_hash: await hash('x'),
      onboarding_status: 'accepted',
    });
    const req = (ip: string) => {
      const r = createMockRequest('/FLOOD-IPS');
      (r.socket as { remoteAddress?: string }).remoteAddress = ip;
      return r;
    };
    await authenticateConnection(req('203.0.113.1'), logger, sql, '203.0.113.1');
    await authenticateConnection(req('198.51.100.2'), logger, sql, '198.51.100.2');
    for (let i = 0; i < 30; i++) {
      await authenticateConnection(
        req(`192.0.2.${String(i)}`),
        logger,
        sql,
        `192.0.2.${String(i)}`,
      );
    }
    await flushConnectionFailureLogs();
    const update = statements.find((s) => s.text.includes('UPDATE connection_logs'));
    const patch = update?.values.find((v) => typeof v === 'object' && v != null) as {
      count: number;
      remoteAddresses: string[];
      remoteAddressesDropped: number;
    };
    expect(patch.count).toBe(32);
    expect(patch.remoteAddresses).toContain('203.0.113.1');
    expect(patch.remoteAddresses).toContain('198.51.100.2');
    expect(patch.remoteAddresses).toHaveLength(20);
    expect(patch.remoteAddressesDropped).toBe(12);
  });

  it('never promotes a pending profile that is not an upgrade', async () => {
    const { sql, statements } = recordingSql({
      id: 'db-id-downgrade',
      security_profile: 1,
      pending_security_profile: 0,
      basic_auth_password_hash: await hash('x'),
      onboarding_status: 'accepted',
    });
    const result = await authenticateConnection(createMockRequest('/DOWNGRADE'), logger, sql);
    expect(result.authenticated).toBe(false);
    expect(statements.some((s) => s.text.includes('UPDATE charging_stations'))).toBe(false);
  });
});

describe('rejectionFor', () => {
  it('challenges credential failures with 401 and WWW-Authenticate', () => {
    const rejection = rejectionFor({
      authenticated: false,
      stationId: 'CS-1',
      stationDbId: 'sta_1',
      failure: 'credentials',
    });
    expect(rejection.status).toBe(401);
    expect(rejection.headers?.['WWW-Authenticate']).toMatch(/^Basic realm="OCPP"/);
  });

  it('rejects TLS and client certificate failures with 401 and no challenge', () => {
    for (const failure of ['tls_required', 'client_certificate'] as const) {
      const rejection = rejectionFor({
        authenticated: false,
        stationId: 'CS-1',
        stationDbId: 'sta_1',
        failure,
      });
      expect(rejection.status).toBe(401);
      expect(rejection.headers).toBeUndefined();
    }
  });

  it('maps unknown, blocked and unavailable to 404, 403 and 503', () => {
    const base = { authenticated: false, stationId: 'CS-1', stationDbId: null };
    expect(rejectionFor({ ...base, failure: 'unknown_station' }).status).toBe(404);
    expect(rejectionFor({ ...base, failure: 'blocked' }).status).toBe(403);
    expect(rejectionFor({ ...base, failure: 'unavailable' }).status).toBe(503);
    expect(rejectionFor(base).status).toBe(503);
  });

  it('answers a locked-out station with 429 and Retry-After', () => {
    const rejection = rejectionFor({
      authenticated: false,
      stationId: 'CS-1',
      stationDbId: 'sta_1',
      failure: 'locked_out',
      retryAfterSeconds: 42,
    });
    expect(rejection.status).toBe(429);
    expect(rejection.headers?.['Retry-After']).toBe('42');
  });

  it('tells a station when to retry after a 503', () => {
    const base = { authenticated: false, stationId: 'CS-1', stationDbId: null };
    const retryAfter = Number(
      rejectionFor({ ...base, failure: 'unavailable' }).headers?.['Retry-After'],
    );
    expect(retryAfter).toBeGreaterThanOrEqual(RETRY_AFTER_BASE_SECONDS);
    expect(retryAfter).toBeLessThanOrEqual(RETRY_AFTER_BASE_SECONDS + RETRY_AFTER_JITTER_SECONDS);
  });

  it('spreads Retry-After over the jitter range in whole seconds', () => {
    expect(serviceUnavailable(() => 0)).toEqual({
      status: 503,
      message: 'Service Unavailable',
      headers: { 'Retry-After': String(RETRY_AFTER_BASE_SECONDS) },
    });
    expect(serviceUnavailable(() => 0.999).headers?.['Retry-After']).toBe(
      String(RETRY_AFTER_BASE_SECONDS + RETRY_AFTER_JITTER_SECONDS),
    );
  });
});

describe('authenticateConnection with a pending security profile upgrade', () => {
  const PASSWORD = 'pending-upgrade-pw';
  let passwordHash = '';
  const basic = (user: string): string =>
    'Basic ' + Buffer.from(`${user}:${PASSWORD}`).toString('base64');

  // Records each query's SQL text and values, answering the station lookup
  // and, with `promoted`, the promotion's compare-and-set.
  function recordingSql(station: Record<string, unknown>, promoted = true) {
    const queries: { text: string; values: unknown[] }[] = [];
    const fn = vi.fn();
    const proxy = new Proxy(fn, {
      apply(_t, _this, args: unknown[]) {
        const [strings, ...values] = args as [TemplateStringsArray, ...unknown[]];
        const text = strings.join('?');
        queries.push({ text, values });
        if (text.includes('pending_security_profile = NULL')) {
          return Promise.resolve(promoted ? [{ id: station['id'] }] : []) as unknown;
        }
        return Promise.resolve(text.includes('FROM charging_stations') ? [station] : []) as unknown;
      },
      get(target, prop) {
        if (prop === 'then') return undefined;
        if (prop === 'json') return (v: unknown) => v;
        return target[prop as keyof typeof target];
      },
    });
    return { sql: proxy as unknown as Parameters<typeof authenticateConnection>[2], queries };
  }

  beforeEach(async () => {
    if (passwordHash === '') {
      passwordHash = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    }
  });

  it('accepts the pending profile and promotes it (A05.FR.06)', async () => {
    const { sql, queries } = recordingSql({
      id: 'sta_up',
      security_profile: 0,
      pending_security_profile: 1,
      basic_auth_password_hash: passwordHash,
      onboarding_status: 'accepted',
    });
    const result = await authenticateConnection(
      createMockRequest('/CS-UP', basic('CS-UP')),
      createMockLogger(),
      sql,
    );

    expect(result.authenticated).toBe(true);
    const update = queries.find((q) => q.text.includes('UPDATE charging_stations'));
    expect(update?.text).toContain('pending_security_profile = NULL');
    expect(update?.values).toEqual([1, 1, 'sta_up', 1, 1]);
    // The password hash is cleared only for an upgrade to Mutual TLS (profile 3).
    expect(update?.text).toMatch(/basic_auth_password_hash =\s+CASE WHEN/);
    expect(queries.some((q) => q.values.includes('security_profile_upgraded'))).toBe(true);
    expect(mockWriteAudit).toHaveBeenCalledWith(
      { table: expect.anything() as unknown, idColumn: 'station_id' },
      {
        entityId: 'sta_up',
        entityIdSnapshot: 'sta_up',
        action: 'updated',
        actor: 'ocpp',
        actorLabel: 'security_profile_upgraded',
        before: { securityProfile: 0, pendingSecurityProfile: 1 },
        after: { securityProfile: 1, pendingSecurityProfile: null },
        notes: 'The station connected with the pending security profile',
      },
      undefined,
      expect.anything(),
    );
  });

  /** A sql stand-in: the lookup reads `before`, the lock (`FOR NO KEY UPDATE`) reads `now`. */
  function replacedSql(before: Record<string, unknown>, now: string | null, offered: string[]) {
    const base = recordingSql(before);
    const { queries } = base;
    const tag = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
      const text = strings.join('?');
      if (!text.includes('FOR NO KEY UPDATE') && !text.includes('FOR UPDATE')) {
        return (base.sql as unknown as typeof tag)(strings, ...values);
      }
      queries.push({ text, values });
      return Promise.resolve(
        text.includes('FROM charging_stations')
          ? [{ basic_auth_password_hash: now }]
          : [{ offered, running: false }],
      );
    };
    const sql = Object.assign(tag, {
      json: (v: unknown) => v,
      begin: (work: (tx: typeof tag) => Promise<unknown>) => work(tag),
    });
    return { sql: sql as unknown as Parameters<typeof authenticateConnection>[2], queries };
  }
  const onProfile1 = (hashInUse: string, offeredHashes: string[] = []) => ({
    id: 'sta_replaced',
    security_profile: 1,
    pending_security_profile: null,
    basic_auth_password_hash: hashInUse,
    offered_password_hashes: offeredHashes,
    onboarding_status: 'accepted',
  });
  const signIn = (sql: Parameters<typeof authenticateConnection>[2]) =>
    authenticateConnection(createMockRequest('/CS-UP', basic('CS-UP')), createMockLogger(), sql);

  // M3: a setup code replaced every password while the sign-in ran.
  it.each([
    ['in use', false],
    ['offered', true],
  ])('refuses a password replaced since it was read (%s)', async (_what, wasOffered) => {
    const other = await hash('some-other-password', { ...STATION_PASSWORD_HASH_OPTIONS });
    const { sql, queries } = replacedSql(
      wasOffered ? onProfile1(other, [passwordHash]) : onProfile1(passwordHash),
      other,
      [],
    );
    expect(await signIn(sql)).toMatchObject({ authenticated: false, failure: 'credentials' });
    expect(queries.some((q) => q.text.includes('UPDATE charging_stations'))).toBe(false);
  });

  it('refuses when no password is left', async () => {
    const { sql } = replacedSql(onProfile1(passwordHash), null, []);
    expect(await signIn(sql)).toMatchObject({ authenticated: false, failure: 'credentials' });
  });

  // A rehash of another connection stores the same password under a new hash.
  it('accepts the same password under another hash', async () => {
    const rehashed = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    const { sql } = replacedSql(onProfile1(passwordHash), rehashed, []);
    expect(await signIn(sql)).toMatchObject({ authenticated: true });
  });

  it('sends the station away to try again when the database does not confirm', async () => {
    const { sql } = replacedSql(onProfile1(passwordHash), null, []);
    const failing = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]) =>
        strings.join('?').includes('FOR NO KEY UPDATE')
          ? Promise.reject(new Error('db down'))
          : (sql as unknown as (s: TemplateStringsArray, ...v: unknown[]) => Promise<unknown[]>)(
              strings,
              ...values,
            ),
      { json: (v: unknown) => v },
    ) as unknown as typeof sql;
    expect(await signIn(failing)).toMatchObject({ authenticated: false, failure: 'unavailable' });
  });

  it('refuses a password that is neither in use nor offered, as one failed attempt', async () => {
    const other = await hash('some-other-password', { ...STATION_PASSWORD_HASH_OPTIONS });
    const { sql, queries } = recordingSql({
      id: 'sta_up_wrong',
      security_profile: 1,
      pending_security_profile: null,
      basic_auth_password_hash: other,
      offered_password_hashes: [other, other],
      onboarding_status: 'accepted',
    });
    const result = await authenticateConnection(
      createMockRequest('/CS-UP', basic('CS-UP')),
      createMockLogger(),
      sql,
    );
    expect(result).toMatchObject({ authenticated: false, failure: 'credentials' });
    expect(queries.some((q) => q.text.includes('UPDATE station_security_changes'))).toBe(false);
  });

  it('writes no station audit row when another connection promoted it first', async () => {
    mockWriteAudit.mockClear();
    const { sql } = recordingSql(
      {
        id: 'sta_up',
        security_profile: 0,
        pending_security_profile: 1,
        basic_auth_password_hash: passwordHash,
        onboarding_status: 'accepted',
      },
      false,
    );
    const result = await authenticateConnection(
      createMockRequest('/CS-UP', basic('CS-UP')),
      createMockLogger(),
      sql,
    );
    expect(result.authenticated).toBe(true);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('still accepts the current profile while the upgrade is pending, without logging failures', async () => {
    const { sql, queries } = recordingSql({
      id: 'sta_up',
      security_profile: 0,
      pending_security_profile: 1,
      basic_auth_password_hash: passwordHash,
      onboarding_status: 'accepted',
    });
    const result = await authenticateConnection(
      createMockRequest('/CS-UP'),
      createMockLogger(),
      sql,
    );

    expect(result.authenticated).toBe(true);
    expect(queries.some((q) => q.text.includes('SET security_profile'))).toBe(false);
    expect(queries.some((q) => q.values.includes('auth_failed'))).toBe(false);
  });

  it('does not promote to TLS profile 2 on a plain connection; profile 1 still applies', async () => {
    const { sql, queries } = recordingSql({
      id: 'sta_up',
      security_profile: 1,
      pending_security_profile: 2,
      basic_auth_password_hash: passwordHash,
      onboarding_status: 'accepted',
    });
    const result = await authenticateConnection(
      createMockRequest('/CS-UP', basic('CS-UP')),
      createMockLogger(),
      sql,
    );

    expect(result.authenticated).toBe(true);
    expect(queries.some((q) => q.text.includes('SET security_profile'))).toBe(false);
  });

  it('rejects the lower profile once the upgrade is promoted (A05.FR.07)', async () => {
    const { sql } = recordingSql({
      id: 'sta_up',
      security_profile: 1,
      pending_security_profile: null,
      basic_auth_password_hash: passwordHash,
      onboarding_status: 'accepted',
    });
    const result = await authenticateConnection(
      createMockRequest('/CS-UP'),
      createMockLogger(),
      sql,
    );

    expect(result.authenticated).toBe(false);
    expect(result.failure).toBe('credentials');
  });
});

describe('authenticateConnection stores the negotiated OCPP protocol', () => {
  // Records each query; the station lookup answers `station`, an UPDATE can fail.
  function protocolSql(station: Record<string, unknown>, failUpdate = false) {
    const queries: { text: string; values: unknown[] }[] = [];
    const proxy = new Proxy(vi.fn(), {
      apply(_t, _this, args: unknown[]) {
        const [strings, ...values] = args as [TemplateStringsArray, ...unknown[]];
        const text = strings.join('?');
        queries.push({ text, values });
        if (failUpdate && text.includes('UPDATE charging_stations')) {
          return Promise.reject(new Error('write CONNECT_TIMEOUT')) as unknown;
        }
        return Promise.resolve(text.includes('FROM charging_stations') ? [station] : []) as unknown;
      },
      get(target, prop) {
        if (prop === 'then') return undefined;
        if (prop === 'json') return (v: unknown) => v;
        return target[prop as keyof typeof target];
      },
    });
    return { sql: proxy as unknown as Parameters<typeof authenticateConnection>[2], queries };
  }

  function protocolUpdates(queries: { text: string; values: unknown[] }[]) {
    return queries.filter((q) => q.text.includes('SET ocpp_protocol'));
  }

  const sp0Station = (ocppProtocol: string | null) => ({
    id: 'sta_proto',
    security_profile: 0,
    pending_security_profile: null,
    basic_auth_password_hash: null,
    onboarding_status: 'accepted',
    ocpp_protocol: ocppProtocol,
  });

  function requestOffering(protocols: string): IncomingMessage {
    const req = createMockRequest('/CS-PROTO');
    req.headers['sec-websocket-protocol'] = protocols;
    return req;
  }

  it('writes the protocol of a new station before the upgrade completes', async () => {
    const { sql, queries } = protocolSql(sp0Station(null));
    const result = await authenticateConnection(
      requestOffering('ocpp2.1'),
      createMockLogger(),
      sql,
    );

    expect(result.authenticated).toBe(true);
    const updates = protocolUpdates(queries);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.values).toEqual(['ocpp2.1', 'sta_proto', 'ocpp2.1']);
  });

  it('stores the protocol the upgrade selects: 2.1 over 1.6', async () => {
    const { sql, queries } = protocolSql(sp0Station('ocpp1.6'));
    await authenticateConnection(requestOffering('ocpp1.6, ocpp2.1'), createMockLogger(), sql);

    expect(protocolUpdates(queries)[0]?.values[0]).toBe('ocpp2.1');
  });

  it('replaces the previous protocol of a station that reconnects with another one', async () => {
    const { sql, queries } = protocolSql(sp0Station('ocpp2.1'));
    await authenticateConnection(requestOffering('ocpp1.6'), createMockLogger(), sql);

    expect(protocolUpdates(queries)[0]?.values[0]).toBe('ocpp1.6');
  });

  it('writes nothing when the stored protocol already matches', async () => {
    const { sql, queries } = protocolSql(sp0Station('ocpp2.1'));
    const result = await authenticateConnection(
      requestOffering('ocpp2.1'),
      createMockLogger(),
      sql,
    );

    expect(result.authenticated).toBe(true);
    expect(protocolUpdates(queries)).toHaveLength(0);
  });

  it('stores the protocol the upgrade selects: 2.0.1 over 1.6', async () => {
    const { sql, queries } = protocolSql(sp0Station('ocpp1.6'));
    await authenticateConnection(requestOffering('ocpp1.6, ocpp2.0.1'), createMockLogger(), sql);

    expect(protocolUpdates(queries)[0]?.values[0]).toBe('ocpp2.0.1');
  });

  it('writes nothing when no supported subprotocol is offered', async () => {
    const { sql, queries } = protocolSql(sp0Station(null));
    await authenticateConnection(requestOffering('ocpp2.0'), createMockLogger(), sql);

    expect(protocolUpdates(queries)).toHaveLength(0);
  });

  it('writes nothing for a rejected connection', async () => {
    const { sql, queries } = protocolSql({ ...sp0Station(null), security_profile: 1 });
    const result = await authenticateConnection(
      requestOffering('ocpp2.1'),
      createMockLogger(),
      sql,
    );

    expect(result.authenticated).toBe(false);
    expect(protocolUpdates(queries)).toHaveLength(0);
  });

  it('still accepts the station and warns when the write fails', async () => {
    const { sql } = protocolSql(sp0Station(null), true);
    const logger = createMockLogger();
    const result = await authenticateConnection(requestOffering('ocpp2.1'), logger, sql);

    expect(result.authenticated).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationDbId: 'sta_proto', protocol: 'ocpp2.1' }),
      'Failed to store the negotiated OCPP protocol at connection',
    );
  });
});

describe('authenticateConnection password cache and rehash', () => {
  const PASSWORD = 'cache-and-rehash-pw1';
  const auth = (password: string): string =>
    'Basic ' + Buffer.from(`CS-CACHE:${password}`).toString('base64');

  function stationSql(
    station: Record<string, unknown>,
    updateRows: unknown[] = [{ id: station['id'] }],
  ) {
    const queries: { text: string; values: unknown[] }[] = [];
    const fn = vi.fn();
    const proxy = new Proxy(fn, {
      apply(_t, _this, args: unknown[]) {
        const [strings, ...values] = args as [TemplateStringsArray, ...unknown[]];
        const text = strings.join('?');
        queries.push({ text, values });
        if (text.includes('FROM charging_stations')) return Promise.resolve([station]);
        if (text.includes('UPDATE charging_stations')) return Promise.resolve(updateRows);
        return Promise.resolve([]) as unknown;
      },
      get(target, prop) {
        if (prop === 'then') return undefined;
        if (prop === 'json') return (v: unknown) => v;
        return target[prop as keyof typeof target];
      },
    });
    return { sql: proxy as unknown as Parameters<typeof authenticateConnection>[2], queries };
  }

  function sp1(passwordHash: string): Record<string, unknown> {
    return {
      id: 'sta_cache',
      security_profile: 1,
      pending_security_profile: null,
      basic_auth_password_hash: passwordHash,
      onboarding_status: 'accepted',
    };
  }

  const rehashes = (queries: { text: string; values: unknown[] }[]) =>
    queries.filter((q) => q.text.includes('SET basic_auth_password_hash'));

  beforeEach(() => {
    verifyMock.mockClear();
  });

  it('skips argon2 for a reconnect with the same password and stored hash', async () => {
    const storedHash = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    const verifier = new StationPasswordVerifier({ cache: new StationAuthCache() });
    const { sql } = stationSql(sp1(storedHash));
    const req = () => createMockRequest('/CS-CACHE', auth(PASSWORD));

    const first = await authenticateConnection(
      req(),
      createMockLogger(),
      sql,
      null,
      false,
      verifier,
    );
    const second = await authenticateConnection(
      req(),
      createMockLogger(),
      sql,
      null,
      false,
      verifier,
    );

    expect(first.authenticated).toBe(true);
    expect(second.authenticated).toBe(true);
    expect(verifyMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a wrong password after a cached success, through argon2', async () => {
    const storedHash = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    const verifier = new StationPasswordVerifier({ cache: new StationAuthCache() });
    const { sql, queries } = stationSql(sp1(storedHash));

    await authenticateConnection(
      createMockRequest('/CS-CACHE', auth(PASSWORD)),
      createMockLogger(),
      sql,
      null,
      false,
      verifier,
    );
    const wrong = await authenticateConnection(
      createMockRequest('/CS-CACHE', auth('wrong-password-0001')),
      createMockLogger(),
      sql,
      null,
      false,
      verifier,
    );

    expect(wrong).toMatchObject({ authenticated: false, failure: 'credentials' });
    expect(verifyMock).toHaveBeenCalledTimes(2);
    expect(queries.some((q) => q.values.includes('auth_failed'))).toBe(true);
  });

  it('rejects the old password once the stored hash changed, even with a cached entry', async () => {
    const oldHash = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    const newHash = await hash('new-password-000001', { ...STATION_PASSWORD_HASH_OPTIONS });
    const verifier = new StationPasswordVerifier({ cache: new StationAuthCache() });
    const req = () => createMockRequest('/CS-CACHE', auth(PASSWORD));

    const before = await authenticateConnection(
      req(),
      createMockLogger(),
      stationSql(sp1(oldHash)).sql,
      null,
      false,
      verifier,
    );
    // No invalidation message: the changed row alone must refuse the old password.
    const after = await authenticateConnection(
      req(),
      createMockLogger(),
      stationSql(sp1(newHash)).sql,
      null,
      false,
      verifier,
    );

    expect(before.authenticated).toBe(true);
    expect(after).toMatchObject({ authenticated: false, failure: 'credentials' });
  });

  it('keeps the TLS requirement of a station moved to profile 2 despite a cached password', async () => {
    const storedHash = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    const verifier = new StationPasswordVerifier({ cache: new StationAuthCache() });
    const req = () => createMockRequest('/CS-CACHE', auth(PASSWORD));

    await authenticateConnection(
      req(),
      createMockLogger(),
      stationSql(sp1(storedHash)).sql,
      null,
      false,
      verifier,
    );
    const sp2 = await authenticateConnection(
      req(),
      createMockLogger(),
      stationSql({ ...sp1(storedHash), security_profile: 2 }).sql,
      null,
      false,
      verifier,
    );

    expect(sp2).toMatchObject({ authenticated: false, failure: 'tls_required' });
  });

  it('rehashes a hash stored with the argon2 defaults, guarded by the old hash', async () => {
    const legacyHash = await hash(PASSWORD);
    const verifier = new StationPasswordVerifier({ cache: new StationAuthCache() });
    const { sql, queries } = stationSql(sp1(legacyHash));

    const result = await authenticateConnection(
      createMockRequest('/CS-CACHE', auth(PASSWORD)),
      createMockLogger(),
      sql,
      null,
      false,
      verifier,
    );

    expect(result.authenticated).toBe(true);
    // The station is accepted before the rehash: it runs in the background.
    expect(rehashes(queries)).toHaveLength(0);
    expect(verifier.stats().rehashPending).toBe(1);
    await verifier.whenRehashIdle();
    const [update] = rehashes(queries);
    expect(update?.text).toContain('AND basic_auth_password_hash = ');
    const [newHash, stationDbId, guard] = update?.values as [string, string, string];
    expect(stationDbId).toBe('sta_cache');
    expect(guard).toBe(legacyHash);
    expect(newHash).toContain('$argon2id$v=19$m=19456,t=2,p=1$');
    expect(await verify(newHash, PASSWORD)).toBe(true);
    // The new hash is cached, so the next connection with it skips argon2.
    expect(verifier.stats().cacheEntries).toBe(1);
  });

  it('does not rehash a hash that already uses the station parameters', async () => {
    const storedHash = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    const { sql, queries } = stationSql(sp1(storedHash));

    await authenticateConnection(
      createMockRequest('/CS-CACHE', auth(PASSWORD)),
      createMockLogger(),
      sql,
    );

    expect(rehashes(queries)).toHaveLength(0);
  });

  it('does not rehash after a wrong password', async () => {
    const legacyHash = await hash(PASSWORD);
    const { sql, queries } = stationSql(sp1(legacyHash));

    await authenticateConnection(
      createMockRequest('/CS-CACHE', auth('wrong-password-0001')),
      createMockLogger(),
      sql,
    );

    expect(rehashes(queries)).toHaveLength(0);
  });

  it('still accepts the station and warns when the rehash write fails', async () => {
    const legacyHash = await hash(PASSWORD);
    const queries: string[] = [];
    const fn = vi.fn();
    const sql = new Proxy(fn, {
      apply(_t, _this, args: unknown[]) {
        const text = (args[0] as TemplateStringsArray).join('?');
        queries.push(text);
        if (text.includes('FROM charging_stations')) return Promise.resolve([sp1(legacyHash)]);
        if (text.includes('SET basic_auth_password_hash')) {
          return Promise.reject(new Error('db down'));
        }
        return Promise.resolve([]) as unknown;
      },
      get(target, prop) {
        if (prop === 'then') return undefined;
        if (prop === 'json') return (v: unknown) => v;
        return target[prop as keyof typeof target];
      },
    }) as unknown as Parameters<typeof authenticateConnection>[2];
    const logger = createMockLogger();
    const verifier = new StationPasswordVerifier();

    const result = await authenticateConnection(
      createMockRequest('/CS-CACHE', auth(PASSWORD)),
      logger,
      sql,
      null,
      false,
      verifier,
    );

    expect(result.authenticated).toBe(true);
    await verifier.whenRehashIdle();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationDbId: 'sta_cache' }),
      'Failed to rehash the station password',
    );
  });

  it('does not cache the rehash when an operator changed the password meanwhile', async () => {
    const legacyHash = await hash(PASSWORD);
    const verifier = new StationPasswordVerifier({ cache: new StationAuthCache() });
    // The guarded UPDATE matches no row: the stored hash is no longer the one verified.
    const { sql } = stationSql(sp1(legacyHash), []);

    await authenticateConnection(
      createMockRequest('/CS-CACHE', auth(PASSWORD)),
      createMockLogger(),
      sql,
      null,
      false,
      verifier,
    );
    await verifier.whenRehashIdle();

    // The guarded UPDATE matched nothing; only the legacy hash entry from the verify
    // exists, and the unsaved new hash is never cached.
    const fresh = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    verifyMock.mockClear();
    await verifier.verify('sta_cache', fresh, PASSWORD, '10.0.0.1');
    expect(verifyMock).toHaveBeenCalledTimes(1);
  });

  it('locks a station out after repeated wrong passwords without argon2, still logging auth_failed', async () => {
    const storedHash = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    const verifier = new StationPasswordVerifier({
      cache: new StationAuthCache(),
      backoff: new StationAuthBackoff({ limit: 2 }),
    });
    const { sql, queries } = stationSql(sp1(storedHash));
    const attempt = (password: string) =>
      authenticateConnection(
        createMockRequest('/CS-CACHE', auth(password)),
        createMockLogger(),
        sql,
        null,
        false,
        verifier,
      );

    await attempt('wrong-password-0001');
    await attempt('wrong-password-0002');
    verifyMock.mockClear();
    queries.length = 0;

    const locked = await attempt('wrong-password-0003');
    expect(locked).toMatchObject({ authenticated: false, failure: 'locked_out' });
    expect(locked.retryAfterSeconds).toBeGreaterThan(0);
    expect(verifyMock).not.toHaveBeenCalled();
    expect(queries.some((q) => q.values.includes('auth_failed'))).toBe(true);
    // The right password is refused too while no success is cached.
    expect(await attempt(PASSWORD)).toMatchObject({ failure: 'locked_out' });
  });

  it('keys the lockout on the client IP, so wrong passwords from another address never lock the station out', async () => {
    const storedHash = await hash(PASSWORD, { ...STATION_PASSWORD_HASH_OPTIONS });
    // No cache: the real station must pass through argon2, not a cached success.
    const verifier = new StationPasswordVerifier({
      cache: null,
      backoff: new StationAuthBackoff({ limit: 2 }),
    });
    const { sql } = stationSql(sp1(storedHash));
    const attempt = (password: string, clientIp: string) =>
      authenticateConnection(
        createMockRequest('/CS-CACHE', auth(password)),
        createMockLogger(),
        sql,
        clientIp,
        false,
        verifier,
      );

    await attempt('wrong-password-0001', '203.0.113.9');
    await attempt('wrong-password-0002', '203.0.113.9');
    expect(await attempt(PASSWORD, '203.0.113.9')).toMatchObject({ failure: 'locked_out' });

    // The station on its own address still connects.
    expect(await attempt(PASSWORD, '198.51.100.20')).toMatchObject({ authenticated: true });
  });
});
