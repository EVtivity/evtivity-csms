// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';

const {
  isPncEnabledMock,
  writeAuditMock,
  publishMock,
  eqMock,
  inArrayMock,
  getUserSiteIdsMock,
  checkStationSiteAccessMock,
} = vi.hoisted(() => ({
  inArrayMock: vi.fn((col: unknown, value: unknown) => ({ inArray: [col, value] })),
  getUserSiteIdsMock: vi.fn(),
  checkStationSiteAccessMock: vi.fn(),
  isPncEnabledMock: vi.fn(),
  writeAuditMock: vi.fn(),
  publishMock: vi.fn(),
  eqMock: vi.fn((col: unknown, value: unknown) => ({ eq: [col, value] })),
}));

let dbResults: unknown[][] = [];
const chains: Record<string, ReturnType<typeof vi.fn>>[] = [];
function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  for (const m of [
    'values',
    'returning',
    'where',
    'from',
    'set',
    'orderBy',
    'limit',
    'offset',
    'leftJoin',
  ]) {
    chain[m] = vi.fn(() => chain);
  }
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) =>
    Promise.resolve(dbResults.shift() ?? []).then(resolve, reject);
  chains.push(chain as Record<string, ReturnType<typeof vi.fn>>);
  return chain;
}

const permissionMock = vi.hoisted(() => vi.fn(async (): Promise<boolean> => true));
vi.mock('../middleware/rbac.js', () => ({
  authorize:
    () =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    },
  invalidatePermissionCache: vi.fn(),
  requestHasPermission: permissionMock,
}));

vi.mock('@evtivity/database', async () => ({
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  db: {
    insert: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    select: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
  },
  client: {},
  pkiCaCertificates: { id: 'ca.id', certificateType: 'ca.type', status: 'ca.status' },
  pkiCsrRequests: { id: 'csr.id', status: 'csr.status', stationId: 'csr.stationId' },
  stationCertificates: { stationId: 'sc.stationId', status: 'sc.status' },
  certificateInstalls: {},
  chargingStations: { id: 'cs.id', siteId: 'cs.siteId' },
  certificateAuditLog: {},
  writeAudit: writeAuditMock,
  isPncEnabled: isPncEnabledMock,
}));

// Runs against a real database in 50-pnc and OCPP v21/106.
const acceptMock = vi.hoisted(() =>
  vi.fn(async (): Promise<string | { problem: string }> => 'not_a_certificate'),
);
vi.mock('@evtivity/ocpp', () => ({
  csrSubject: () => 'CN=CS-1',
  HAND_SIGN_PROBLEMS: ['other_name'],
  acceptHandSignedCertificate: acceptMock,
}));

vi.mock('drizzle-orm', () => ({
  getTableColumns: () => ({}),
  eq: eqMock,
  and: vi.fn((...args: unknown[]) => ({ and: args })),
  inArray: inArrayMock,
  desc: vi.fn(),
  count: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
}));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: getUserSiteIdsMock,
  checkStationSiteAccess: checkStationSiteAccessMock,
  requireAllSiteAccess: async (
    _request: unknown,
    reply: { status: (code: number) => { send: (body: unknown) => Promise<unknown> } },
    notFound: unknown,
  ) => {
    if ((await getUserSiteIdsMock()) == null) return true;
    await reply.status(404).send(notFound);
    return false;
  },
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({
    publish: publishMock,
    subscribe: async () => ({ unsubscribe: async () => {} }),
  }),
}));

import { registerAuth } from '../plugins/auth.js';
import { pncCertificateRoutes } from '../routes/pnc-certificates.js';
import { db, inOperatorStation } from '@evtivity/database';

// Static EC P-256 test CA certificate ("OCTT Test SubCA", self-signed).
const CA_PEM =
  '-----BEGIN CERTIFICATE-----\nMIIBwDCCAWegAwIBAgIUZECvpIEtJpg5M81GyF1tIhfEW0wwCgYIKoZIzj0EAwIw\nNjELMAkGA1UEBhMCVVMxDTALBgNVBAoMBE9DVFQxGDAWBgNVBAMMD09DVFQgVGVz\ndCBTdWJDQTAeFw0yNjEwMDEwNDIwMDlaFw00NjA5MjYwNDIwMDlaMDYxCzAJBgNV\nBAYTAlVTMQ0wCwYDVQQKDARPQ1RUMRgwFgYDVQQDDA9PQ1RUIFRlc3QgU3ViQ0Ew\nWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAT+qQsfHqmJiCAQJkymKj708QyTL0Rn\nP4b77NukVQE05xLIfskSpe2DLXc3lNd29/OKm4fFEDG46Iz4QDZA1JC6o1MwUTAd\nBgNVHQ4EFgQUdHkHYZNbQefOYBAsx1d/dEQsQKMwHwYDVR0jBBgwFoAUdHkHYZNb\nQefOYBAsx1d/dEQsQKMwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBE\nAiBGD8rOkl+2S1veyMAx/QHmPXf9P81hVEgKUS8pXFkm2QIgBNCse6lUAVjkTD2Q\nd8v4ytiikkthrqvxTvMQxx90720=\n-----END CERTIFICATE-----';

const TS = '2026-10-02T00:00:00.000Z';
const STATION_ID = 'sta_000000000001';

const caRow = {
  id: 3,
  certificateType: 'V2GRootCertificate',
  certificate: 'PEM',
  serialNumber: '01',
  issuer: 'CN=Root',
  subject: 'CN=Root',
  validFrom: TS,
  validTo: TS,
  hashAlgorithm: null,
  issuerNameHash: null,
  issuerKeyHash: null,
  status: 'active',
  source: 'hubject',
  createdAt: TS,
  updatedAt: TS,
};

const csrRow = {
  id: 4,
  stationId: STATION_ID,
  stationOcppId: 'CS-1',
  stationStatus: null,
  stationStatusReason: null,
  endsInstallation: false,
  csr: 'CSR',
  certificateType: 'ChargingStationCertificate',
  requestId: 1,
  status: 'pending',
  signedCertificateChain: null,
  providerReference: null,
  errorMessage: null,
  submittedAt: null,
  completedAt: null,
  createdAt: TS,
  updatedAt: TS,
};

const stationCertRow = {
  id: 5,
  stationId: STATION_ID,
  stationOcppId: 'CS-1',
  confirmedAt: null,
  refusedByStation: false,
  certificateType: 'ChargingStationCertificate',
  certificate: 'PEM',
  serialNumber: null,
  issuer: null,
  subject: null,
  validFrom: null,
  validTo: null,
  hashAlgorithm: null,
  issuerNameHash: null,
  issuerKeyHash: null,
  parentCaId: null,
  source: 'station',
  status: 'active',
  createdAt: TS,
  updatedAt: TS,
};

describe('PnC certificate routes under /v1', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    await app.register(rateLimit, { global: false });
    await app.register(
      async (instance) => {
        pncCertificateRoutes(instance);
      },
      { prefix: '/v1' },
    );
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_000000000001' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    dbResults = [];
    chains.length = 0;
    isPncEnabledMock.mockResolvedValue(true);
    writeAuditMock.mockResolvedValue(undefined);
    publishMock.mockResolvedValue(undefined);
    getUserSiteIdsMock.mockResolvedValue(null);
    checkStationSiteAccessMock.mockResolvedValue(true);
    vi.mocked(inOperatorStation).mockClear();
  });

  function call(method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
    return app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload != null ? { payload } : {}),
    });
  }

  describe('PnC feature gate', () => {
    it('returns 403 PNC_DISABLED for certificate routes when PnC is off', async () => {
      isPncEnabledMock.mockResolvedValue(false);
      const res = await call('GET', '/v1/pnc/ca-certificates');
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: 'Plug and Charge is disabled', code: 'PNC_DISABLED' });
      expect(db.select).not.toHaveBeenCalled();
    });

    it('serves certificate routes when PnC is on', async () => {
      dbResults = [[], []];
      const res = await call('GET', '/v1/pnc/ca-certificates');
      expect(res.statusCode).toBe(200);
      expect(isPncEnabledMock).toHaveBeenCalled();
    });
  });

  describe('GET /pnc/ca-certificates', () => {
    it('filters by type and status and pages with the offset', async () => {
      dbResults = [[caRow], [{ count: 11 }]];
      const res = await call(
        'GET',
        '/v1/pnc/ca-certificates?certificateType=V2GRootCertificate&status=active&page=2&limit=5',
      );
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [caRow], total: 11 });
      expect(eqMock).toHaveBeenCalledWith('ca.type', 'V2GRootCertificate');
      expect(eqMock).toHaveBeenCalledWith('ca.status', 'active');
      expect(chains[0]?.['offset']).toHaveBeenCalledWith(5);
      expect(chains[0]?.['limit']).toHaveBeenCalledWith(5);
    });

    it('returns total 0 when the count row is missing', async () => {
      dbResults = [[], []];
      const res = await call('GET', '/v1/pnc/ca-certificates');
      expect(res.json()).toEqual({ data: [], total: 0 });
      expect(eqMock).not.toHaveBeenCalled();
    });
  });

  describe('POST /pnc/ca-certificates', () => {
    it('rejects a certificate that is not valid PEM', async () => {
      const res = await call('POST', '/v1/pnc/ca-certificates', {
        certificateType: 'MORootCertificate',
        certificate: 'not a certificate',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: 'certificate is not a valid PEM-encoded X.509 certificate',
        code: 'CERTIFICATE_UNREADABLE',
      });
      expect(db.insert).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['/v1/pnc/ca-certificates', 'certificate'],
    ['/v1/pnc/csr-requests/4/sign', 'signedCertificateChain'],
  ])('refuses a private key pasted into %s and stores and sends nothing', async (url, field) => {
    const res = await call('POST', url, {
      certificateType: 'MORootCertificate',
      [field]: CA_PEM + '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('CERTIFICATE_ONLY');
    expect(db.insert).not.toHaveBeenCalled();
    expect(acceptMock).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  describe('trust store writes for a site-restricted user', () => {
    it.each([
      [
        'POST',
        '/v1/pnc/ca-certificates',
        { certificateType: 'MORootCertificate', certificate: 'x' },
      ],
      ['DELETE', '/v1/pnc/ca-certificates/1', undefined],
      ['POST', '/v1/pnc/refresh-root-certificates', {}],
    ] as const)(
      '%s %s answers 404 CA_CERT_NOT_FOUND without a write',
      async (method, url, body) => {
        getUserSiteIdsMock.mockResolvedValue(['sit_a']);
        // Another user: the refresh rate limit counts per user.
        const restricted = app.jwt.sign({ userId: 'usr_000000000009', roleId: 'rol_000000000001' });
        const res = await app.inject({
          method,
          url,
          headers: { authorization: `Bearer ${restricted}` },
          ...(body != null ? { payload: body } : {}),
        });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({
          error: 'CA certificate not found',
          code: 'CA_CERT_NOT_FOUND',
        });
        expect(db.insert).not.toHaveBeenCalled();
        expect(db.delete).not.toHaveBeenCalled();
        expect(publishMock).not.toHaveBeenCalled();
      },
    );
  });

  describe('GET /pnc/csr-requests', () => {
    it('filters by status and station', async () => {
      dbResults = [[csrRow], [{ count: 1 }]];
      const res = await call('GET', `/v1/pnc/csr-requests?status=pending&stationId=${STATION_ID}`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [{ ...csrRow, subject: 'CN=CS-1' }], total: 1 });
      expect(eqMock).toHaveBeenCalledWith('csr.status', 'pending');
      expect(eqMock).toHaveBeenCalledWith('csr.stationId', STATION_ID);
      // A list for one station (the conformance runner's lookup) keeps it.
      expect(vi.mocked(inOperatorStation)).not.toHaveBeenCalled();
    });

    it('returns total 0 without filters when no count row', async () => {
      dbResults = [[], []];
      const res = await call('GET', '/v1/pnc/csr-requests');
      expect(res.json()).toEqual({ data: [], total: 0 });
      // The fleet list leaves out conformance test stations.
      expect(vi.mocked(inOperatorStation)).toHaveBeenCalledWith('csr.stationId');
    });
  });

  describe('POST /pnc/csr-requests/:id/sign', () => {
    it.each([
      ['not_a_certificate', 400, 'CERTIFICATE_UNREADABLE'],
      ['other_key', 400, 'CERTIFICATE_NOT_FOR_REQUEST'],
      ['expired', 400, 'CERTIFICATE_EXPIRED'],
      ['revoked', 409, 'CERTIFICATE_REVOKED'],
      ['wrong_order', 400, 'CERTIFICATE_CHAIN_ORDER'],
      ['not_yet_valid', 400, 'CERTIFICATE_NOT_YET_VALID'],
      ['not_open', 404, 'CSR_NOT_FOUND'],
    ])('answers %s with %i %s and audits nothing', async (result, status, code) => {
      acceptMock.mockResolvedValueOnce(result);
      dbResults = [[csrRow]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/sign', {
        signedCertificateChain: 'text',
      });
      expect(res.statusCode).toBe(status);
      expect(res.json().code).toBe(code);
      expect(writeAuditMock).not.toHaveBeenCalled();
    });

    it('signs no server certificate of a Local Controller, which has its own page', async () => {
      dbResults = [[{ ...csrRow, certificateType: 'LCCertificate' }]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/sign', {
        signedCertificateChain: 'text',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
      expect(acceptMock).not.toHaveBeenCalled();
    });

    it('refuses a charger certificate to a user who may not install one', async () => {
      permissionMock.mockResolvedValueOnce(false);
      dbResults = [[csrRow]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/sign', {
        signedCertificateChain: 'text',
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('INSUFFICIENT_PERMISSIONS');
      expect(acceptMock).not.toHaveBeenCalled();
    });

    it('names what is wrong with a certificate of the authority of the CSMS', async () => {
      acceptMock.mockResolvedValueOnce({ problem: 'other_name' });
      dbResults = [[csrRow]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/sign', {
        signedCertificateChain: 'text',
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'CERTIFICATE_NOT_ALLOWED', problem: 'other_name' });
      expect(writeAuditMock).not.toHaveBeenCalled();
    });
  });

  describe('POST /pnc/csr-requests/:id/sign with a valid PEM', () => {
    it('returns 404 when no pending CSR matches', async () => {
      dbResults = [[]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/sign', {
        signedCertificateChain: CA_PEM,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Pending CSR not found', code: 'CSR_NOT_FOUND' });
      expect(db.update).not.toHaveBeenCalled();
      expect(writeAuditMock).not.toHaveBeenCalled();
    });
  });

  describe('POST /pnc/csr-requests/:id/reject', () => {
    it('marks a pending CSR rejected and audits it', async () => {
      dbResults = [[{ stationId: STATION_ID }], [{ id: 4 }]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/reject');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
      expect(chains[1]?.['set']).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'rejected', completedAt: expect.any(Date) }),
      );
      expect(eqMock).toHaveBeenCalledWith('csr.status', 'pending');
      expect(writeAuditMock).toHaveBeenCalledWith(
        expect.objectContaining({ idColumn: 'certificate_id' }),
        expect.objectContaining({ entityId: '4', action: 'csr_rejected' }),
        expect.anything(),
        expect.anything(),
      );
    });

    it.each(['stations:write', 'settings.stationConfig:write'])(
      'needs %s only when an installation ends with it',
      async (missing) => {
        permissionMock.mockImplementation(
          async (...args: unknown[]): Promise<boolean> => args[1] !== missing,
        );
        dbResults = [[{ stationId: STATION_ID, endsInstallation: true }], [{ id: 4 }]];
        const refused = await call('POST', '/v1/pnc/csr-requests/4/reject');
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
        expect(db.update).not.toHaveBeenCalled();
        dbResults = [[{ stationId: STATION_ID, endsInstallation: false }], [{ id: 4 }]];
        expect((await call('POST', '/v1/pnc/csr-requests/4/reject')).statusCode).toBe(200);
        permissionMock.mockImplementation(async () => true);
      },
    );

    it('returns 404 when no pending CSR matches', async () => {
      dbResults = [[]];
      const res = await call('POST', '/v1/pnc/csr-requests/99/reject');
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Pending CSR not found', code: 'CSR_NOT_FOUND' });
      expect(writeAuditMock).not.toHaveBeenCalled();
    });
  });

  describe('site-restricted user', () => {
    beforeEach(() => {
      getUserSiteIdsMock.mockResolvedValue(['sit_a']);
    });

    it('lists only CSRs of stations at the user sites', async () => {
      dbResults = [[csrRow], [{ count: 1 }]];
      const res = await call('GET', '/v1/pnc/csr-requests');
      expect(res.statusCode).toBe(200);
      expect(inArrayMock).toHaveBeenCalledWith('cs.siteId', ['sit_a']);
      expect(inArrayMock).toHaveBeenCalledWith('csr.stationId', expect.anything());
    });

    it('returns an empty CSR page without querying when the user has no sites', async () => {
      getUserSiteIdsMock.mockResolvedValue([]);
      const res = await call('GET', '/v1/pnc/csr-requests');
      expect(res.json()).toEqual({ data: [], total: 0 });
      expect(db.select).not.toHaveBeenCalled();
    });

    it('lists only station certificates of stations at the user sites', async () => {
      dbResults = [[stationCertRow], [{ count: 1 }]];
      const res = await call('GET', '/v1/pnc/station-certificates');
      expect(res.statusCode).toBe(200);
      expect(inArrayMock).toHaveBeenCalledWith('sc.stationId', expect.anything());
    });

    it('refuses to sign a CSR of another site station with 404 and changes nothing', async () => {
      checkStationSiteAccessMock.mockResolvedValue(false);
      dbResults = [[csrRow]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/sign', {
        signedCertificateChain: CA_PEM,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Pending CSR not found', code: 'CSR_NOT_FOUND' });
      expect(checkStationSiteAccessMock).toHaveBeenCalledWith(STATION_ID, 'usr_000000000001');
      expect(db.update).not.toHaveBeenCalled();
      expect(publishMock).not.toHaveBeenCalled();
    });

    it('refuses to sign a CSR without a station', async () => {
      dbResults = [[{ ...csrRow, stationId: null }]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/sign', {
        signedCertificateChain: CA_PEM,
      });
      expect(res.statusCode).toBe(404);
      expect(db.update).not.toHaveBeenCalled();
    });

    it('refuses to reject a CSR of another site station with 404 and changes nothing', async () => {
      checkStationSiteAccessMock.mockResolvedValue(false);
      dbResults = [[{ stationId: STATION_ID }]];
      const res = await call('POST', '/v1/pnc/csr-requests/4/reject');
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Pending CSR not found', code: 'CSR_NOT_FOUND' });
      expect(db.update).not.toHaveBeenCalled();
      expect(writeAuditMock).not.toHaveBeenCalled();
    });
  });

  describe('list sorting', () => {
    const LISTS: Array<{ url: string; keys: string[] }> = [
      {
        url: '/v1/pnc/ca-certificates',
        keys: ['certificateType', 'subject', 'issuer', 'validTo', 'status', 'source'],
      },
      { url: '/v1/pnc/csr-requests', keys: ['certificateType', 'status', 'createdAt', 'source'] },
      {
        url: '/v1/pnc/station-certificates',
        keys: [
          'certificateType',
          'subject',
          'serialNumber',
          'validFrom',
          'validTo',
          'status',
          'source',
        ],
      },
    ];

    it('accepts every sort key in both directions', async () => {
      for (const list of LISTS) {
        for (const sort of list.keys) {
          for (const order of ['asc', 'desc']) {
            dbResults = [[], [{ count: 0 }]];
            const res = await call('GET', `${list.url}?sort=${sort}&order=${order}`);
            expect(res.statusCode, `${list.url} ${sort} ${order}`).toBe(200);
          }
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const list of LISTS) {
        for (const query of ['sort=id', 'sort=pem', 'sort=status&order=up']) {
          const res = await call('GET', `${list.url}?${query}`);
          expect(res.statusCode, `${list.url} ${query}`).toBe(400);
        }
      }
    });
  });

  describe('GET /pnc/station-certificates', () => {
    it('filters by station and status', async () => {
      dbResults = [[stationCertRow], [{ count: 1 }]];
      const res = await call(
        'GET',
        `/v1/pnc/station-certificates?stationId=${STATION_ID}&status=active`,
      );
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [stationCertRow], total: 1 });
      expect(eqMock).toHaveBeenCalledWith('sc.stationId', STATION_ID);
      expect(eqMock).toHaveBeenCalledWith('sc.status', 'active');
      expect(vi.mocked(inOperatorStation)).not.toHaveBeenCalled();
    });

    it('returns total 0 without filters when no count row', async () => {
      dbResults = [[], []];
      const res = await call('GET', '/v1/pnc/station-certificates');
      expect(res.json()).toEqual({ data: [], total: 0 });
      expect(vi.mocked(inOperatorStation)).toHaveBeenCalledWith('sc.stationId');
    });
  });

  describe('POST /pnc/refresh-root-certificates rate limit', () => {
    it('allows three refreshes per minute and refuses the fourth', async () => {
      publishMock.mockRejectedValue(new Error('redis down'));
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await call('POST', '/v1/pnc/refresh-root-certificates');
        codes.push(res.statusCode);
      }
      expect(codes).toEqual([502, 502, 502, 429]);
    });
  });
});
