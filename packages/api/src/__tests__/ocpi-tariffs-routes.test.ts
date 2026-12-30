// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// DB mock helpers
let dbResults: unknown[][] = [];
let dbCallIndex = 0;
function setupDbResults(...results: unknown[][]) {
  dbResults = results;
  dbCallIndex = 0;
}
function makeChain() {
  const chain: Record<string, unknown> = {};
  const methods = [
    'select',
    'from',
    'where',
    'orderBy',
    'limit',
    'offset',
    'innerJoin',
    'leftJoin',
    'groupBy',
    'values',
    'returning',
    'set',
    'onConflictDoUpdate',
    'delete',
    'insert',
    'update',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const r = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  chain['catch'] = (reject?: (r: unknown) => unknown) => Promise.resolve([]).catch(reject);
  return chain;
}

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
}));

const { writeAuditMock } = vi.hoisted(() => ({ writeAuditMock: vi.fn() }));

vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
  },
  ocpiTariffMappings: {},
  tariffs: {},
  pricingGroups: {},
  ocpiPartners: {},
  tariffAuditLog: { name: 'tariff_audit_log' },
  pricingGroupAuditLog: { name: 'pricing_group_audit_log' },
  ocpiPartnerAuditLog: { name: 'ocpi_partner_audit_log' },
  writeAudit: writeAuditMock,
}));

const { publishOcpiTariffPush, allSiteUser } = vi.hoisted(() => ({
  publishOcpiTariffPush: vi.fn(),
  allSiteUser: { value: true },
}));
vi.mock('../lib/ocpi-tariff-push.js', async (importOriginal) => ({
  groupMappingTargets: (await importOriginal<typeof import('../lib/ocpi-tariff-push.js')>())
    .groupMappingTargets,
  publishOcpiTariffPush,
}));
vi.mock('../lib/site-access.js', () => ({
  requireAllSiteAccess: vi.fn(
    async (
      _request: unknown,
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
      notFound: unknown,
    ) => {
      if (allSiteUser.value) return true;
      await reply.status(404).send(notFound);
      return false;
    },
  ),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  isNull: vi.fn(),
  inArray: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  // The list sort renders its direction with sql.raw.
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({
    publish: vi.fn(),
    subscribe: vi.fn(),
  }),
}));

import { registerAuth } from '../plugins/auth.js';
import { ocpiTariffRoutes } from '../routes/ocpi-tariffs.js';

const now = new Date().toISOString();

function makeMapping(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    tariffId: 'trf_000000000001',
    pricingGroupId: null,
    partnerId: 'opr_000000000001',
    ocpiTariffId: 'TARIFF-001',
    createdAt: now,
    updatedAt: now,
    tariffName: 'Standard Rate',
    pricingGroupName: null,
    partnerName: 'Test Partner',
    ...overrides,
  };
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  ocpiTariffRoutes(app);
  await app.ready();
  return app;
}

describe('OCPI tariff mapping routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: 'test-id', roleId: 'test-role' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    publishOcpiTariffPush.mockClear();
    writeAuditMock.mockClear();
    allSiteUser.value = true;
  });

  describe('site-restricted user', () => {
    it('gets 404 on every tariff mapping route and nothing is written', async () => {
      allSiteUser.value = false;
      const headers = { authorization: `Bearer ${token}` };
      const requests = [
        { method: 'GET' as const, url: '/ocpi/tariff-mappings' },
        { method: 'GET' as const, url: '/ocpi/tariff-mappings/1' },
        {
          method: 'POST' as const,
          url: '/ocpi/tariff-mappings',
          payload: { tariffId: 'trf_000000000001', ocpiTariffId: 'T-1' },
        },
        {
          method: 'PATCH' as const,
          url: '/ocpi/tariff-mappings/1',
          payload: { ocpiTariffId: 'T-2' },
        },
        { method: 'DELETE' as const, url: '/ocpi/tariff-mappings/1' },
      ];
      for (const req of requests) {
        const res = await app.inject({ ...req, headers });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({
          error: 'Tariff mapping not found',
          code: 'MAPPING_NOT_FOUND',
        });
      }
      expect(publishOcpiTariffPush).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/ocpi/tariff-mappings sorting', () => {
    it('accepts every sort key in both directions', async () => {
      for (const sort of ['ocpiTariffId', 'partner', 'updatedAt']) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const res = await app.inject({
            method: 'GET',
            url: `/ocpi/tariff-mappings?sort=${sort}&order=${order}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(res.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=ocpi_tariff_mappings.id', 'sort=partner&order=up']) {
        const res = await app.inject({
          method: 'GET',
          url: `/ocpi/tariff-mappings?${query}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode, query).toBe(400);
      }
    });
  });

  // -------------------------------------------------------
  // GET /v1/ocpi/tariff-mappings/:id
  // -------------------------------------------------------

  describe('GET /v1/ocpi/tariff-mappings/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/ocpi/tariff-mappings/1',
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 200 when mapping found', async () => {
      const mapping = makeMapping();
      setupDbResults([mapping]);

      const res = await app.inject({
        method: 'GET',
        url: '/ocpi/tariff-mappings/1',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(String(body.id)).toBe('1');
      expect(body.ocpiTariffId).toBe('TARIFF-001');
      expect(body.tariffName).toBe('Standard Rate');
      expect(body.partnerName).toBe('Test Partner');
    });

    it('returns 404 when mapping not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'GET',
        url: '/ocpi/tariff-mappings/999',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Tariff mapping not found');
      expect(body.code).toBe('MAPPING_NOT_FOUND');
    });

    it('returns 400 for invalid id param', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/ocpi/tariff-mappings/abc',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(400);
    });

    it('returns 400 for negative id', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/ocpi/tariff-mappings/-1',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(400);
    });
  });

  // -------------------------------------------------------
  // POST /v1/ocpi/tariff-mappings
  // -------------------------------------------------------

  describe('POST /v1/ocpi/tariff-mappings', () => {
    function post(payload: Record<string, unknown>) {
      return app.inject({
        method: 'POST',
        url: '/ocpi/tariff-mappings',
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
    }

    it('publishes a pricing group to every partner and pushes it', async () => {
      const mapping = makeMapping({
        id: 5,
        tariffId: null,
        pricingGroupId: 'pgr_000000000001',
        partnerId: null,
        tariffName: null,
        pricingGroupName: 'Default',
        partnerName: null,
      });
      // pricing group exists, id free, no AC or DC id collision, insert, reload
      setupDbResults([{ id: 'pgr_000000000001' }], [], [], [{ id: 5 }], [mapping]);

      const res = await post({ ocpiTariffId: 'TARIFF-001', pricingGroupId: 'pgr_000000000001' });

      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ pricingGroupId: 'pgr_000000000001', tariffId: null });
      expect(publishOcpiTariffPush).toHaveBeenCalledWith({
        targets: [
          {
            partnerId: null,
            ocpiTariffId: 'TARIFF-001',
            tariffId: null,
            pricingGroupId: 'pgr_000000000001',
          },
          {
            partnerId: null,
            ocpiTariffId: 'TARIFF-001-AC',
            tariffId: null,
            pricingGroupId: 'pgr_000000000001',
          },
          {
            partnerId: null,
            ocpiTariffId: 'TARIFF-001-DC',
            tariffId: null,
            pricingGroupId: 'pgr_000000000001',
          },
        ],
      });
      // One row on the pricing group the mapping names, none for a null partner.
      expect(writeAuditMock).toHaveBeenCalledTimes(1);
      expect(writeAuditMock).toHaveBeenCalledWith(
        { table: { name: 'pricing_group_audit_log' }, idColumn: 'pricing_group_id' },
        expect.objectContaining({
          entityId: 'pgr_000000000001',
          action: 'tariff_mapping_changed',
          before: null,
          after: {
            id: 5,
            ocpiTariffId: 'TARIFF-001',
            partnerId: null,
            tariffId: null,
            pricingGroupId: 'pgr_000000000001',
          },
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('trims the OCPI tariff id before storing and pushing it', async () => {
      setupDbResults([{ id: 'trf_000000000001' }], [], [{ id: 7 }], [makeMapping({ id: 7 })]);
      const res = await post({ ocpiTariffId: '  T-1  ', tariffId: 'trf_000000000001' });
      expect(res.statusCode).toBe(201);
      expect(publishOcpiTariffPush).toHaveBeenCalledWith({
        targets: [
          {
            partnerId: null,
            ocpiTariffId: 'T-1',
            tariffId: 'trf_000000000001',
            pricingGroupId: null,
          },
        ],
      });
    });

    it('rejects an OCPI tariff id with characters outside the URL unreserved set', async () => {
      for (const ocpiTariffId of ['T/1', 'T 1', 'T?1', 'T#1', 'T%2F']) {
        const res = await post({ ocpiTariffId, tariffId: 'trf_000000000001' });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      }
      expect(publishOcpiTariffPush).not.toHaveBeenCalled();
    });

    it('rejects a mapping without a source or with both', async () => {
      for (const payload of [
        { ocpiTariffId: 'T-1' },
        {
          ocpiTariffId: 'T-1',
          tariffId: 'trf_000000000001',
          pricingGroupId: 'pgr_000000000001',
        },
      ]) {
        const res = await post(payload);
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
        expect(res.json().details).toHaveProperty('source');
      }
      expect(publishOcpiTariffPush).not.toHaveBeenCalled();
    });

    it('returns 404 for an unknown tariff', async () => {
      setupDbResults([]);
      const res = await post({ ocpiTariffId: 'T-1', tariffId: 'trf_000000000099' });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('TARIFF_NOT_FOUND');
    });

    it('rejects an OCPI tariff id already published to the same partner', async () => {
      setupDbResults([{ id: 'trf_000000000001' }], [{ id: 2 }]);
      const res = await post({ ocpiTariffId: 'T-1', tariffId: 'trf_000000000001' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'OCPI_TARIFF_ID_TAKEN', field: 'ocpiTariffId' });
    });

    it('ignores the removed free-form ocpiTariffData field', async () => {
      setupDbResults([{ id: 'trf_000000000001' }], [], [{ id: 6 }], [makeMapping({ id: 6 })]);
      const res = await post({
        ocpiTariffId: 'T-1',
        tariffId: 'trf_000000000001',
        ocpiTariffData: { elements: [] },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).not.toHaveProperty('ocpiTariffData');
    });
  });

  // -------------------------------------------------------
  // PATCH /v1/ocpi/tariff-mappings/:id
  // -------------------------------------------------------

  describe('PATCH /v1/ocpi/tariff-mappings/:id', () => {
    it('switches to a pricing group and resyncs the old and new ids', async () => {
      const existing = {
        id: 1,
        tariffId: 'trf_000000000001',
        pricingGroupId: null,
        partnerId: null,
        ocpiTariffId: 'OLD-1',
      };
      // existing, group exists, id free, no AC or DC id collision, update, reload
      setupDbResults(
        [existing],
        [{ id: 'pgr_000000000001' }],
        [],
        [],
        [],
        [
          makeMapping({
            tariffId: null,
            pricingGroupId: 'pgr_000000000001',
            ocpiTariffId: 'NEW-1',
          }),
        ],
      );
      const res = await app.inject({
        method: 'PATCH',
        url: '/ocpi/tariff-mappings/1',
        headers: { authorization: `Bearer ${token}` },
        payload: { pricingGroupId: 'pgr_000000000001', ocpiTariffId: 'NEW-1' },
      });
      expect(res.statusCode).toBe(200);
      expect(publishOcpiTariffPush).toHaveBeenCalledWith({
        targets: [
          {
            partnerId: null,
            ocpiTariffId: 'NEW-1',
            tariffId: null,
            pricingGroupId: 'pgr_000000000001',
          },
          {
            partnerId: null,
            ocpiTariffId: 'NEW-1-AC',
            tariffId: null,
            pricingGroupId: 'pgr_000000000001',
          },
          {
            partnerId: null,
            ocpiTariffId: 'NEW-1-DC',
            tariffId: null,
            pricingGroupId: 'pgr_000000000001',
          },
          {
            partnerId: null,
            ocpiTariffId: 'OLD-1',
            tariffId: 'trf_000000000001',
            pricingGroupId: null,
          },
        ],
      });
      // The old tariff and the new pricing group each get the changed fields.
      const change = {
        before: {
          id: 1,
          ocpiTariffId: 'OLD-1',
          tariffId: 'trf_000000000001',
          pricingGroupId: null,
        },
        after: { id: 1, ocpiTariffId: 'NEW-1', tariffId: null, pricingGroupId: 'pgr_000000000001' },
      };
      expect(writeAuditMock).toHaveBeenCalledTimes(2);
      expect(writeAuditMock).toHaveBeenCalledWith(
        { table: { name: 'tariff_audit_log' }, idColumn: 'tariff_id' },
        expect.objectContaining({ entityId: 'trf_000000000001', ...change }),
        expect.anything(),
        expect.anything(),
      );
      expect(writeAuditMock).toHaveBeenCalledWith(
        { table: { name: 'pricing_group_audit_log' }, idColumn: 'pricing_group_id' },
        expect.objectContaining({ entityId: 'pgr_000000000001', ...change }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('trims the OCPI tariff id before storing and pushing it', async () => {
      const existing = {
        id: 1,
        tariffId: 'trf_000000000001',
        pricingGroupId: null,
        partnerId: null,
        ocpiTariffId: 'OLD-1',
      };
      // existing, id free, update, reload
      setupDbResults([existing], [], [], [makeMapping({ ocpiTariffId: 'NEW-1' })]);
      const res = await app.inject({
        method: 'PATCH',
        url: '/ocpi/tariff-mappings/1',
        headers: { authorization: `Bearer ${token}` },
        payload: { ocpiTariffId: '  NEW-1 ' },
      });
      expect(res.statusCode).toBe(200);
      expect(publishOcpiTariffPush).toHaveBeenCalledWith({
        targets: [
          {
            partnerId: null,
            ocpiTariffId: 'NEW-1',
            tariffId: 'trf_000000000001',
            pricingGroupId: null,
          },
          {
            partnerId: null,
            ocpiTariffId: 'OLD-1',
            tariffId: 'trf_000000000001',
            pricingGroupId: null,
          },
        ],
      });
    });

    it('returns 404 for an unknown mapping', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PATCH',
        url: '/ocpi/tariff-mappings/9',
        headers: { authorization: `Bearer ${token}` },
        payload: { ocpiTariffId: 'X' },
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // -------------------------------------------------------
  // DELETE /v1/ocpi/tariff-mappings/:id
  // -------------------------------------------------------

  describe('DELETE /v1/ocpi/tariff-mappings/:id', () => {
    it('deletes the mapping and asks the OCPI server to resync its id', async () => {
      setupDbResults([
        {
          partnerId: 'opr_000000000001',
          ocpiTariffId: 'T-1',
          tariffId: 'trf_000000000001',
          pricingGroupId: null,
        },
      ]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/ocpi/tariff-mappings/1',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(publishOcpiTariffPush).toHaveBeenCalledWith({
        targets: [
          {
            partnerId: 'opr_000000000001',
            ocpiTariffId: 'T-1',
            tariffId: 'trf_000000000001',
            pricingGroupId: null,
          },
        ],
      });
      const before = {
        id: 1,
        partnerId: 'opr_000000000001',
        ocpiTariffId: 'T-1',
        tariffId: 'trf_000000000001',
        pricingGroupId: null,
      };
      expect(writeAuditMock).toHaveBeenCalledTimes(2);
      expect(writeAuditMock).toHaveBeenCalledWith(
        { table: { name: 'tariff_audit_log' }, idColumn: 'tariff_id' },
        expect.objectContaining({ entityId: 'trf_000000000001', before, after: null }),
        expect.anything(),
        expect.anything(),
      );
      expect(writeAuditMock).toHaveBeenCalledWith(
        { table: { name: 'ocpi_partner_audit_log' }, idColumn: 'ocpi_partner_id' },
        expect.objectContaining({
          entityId: 'opr_000000000001',
          action: 'tariff_mapping_changed',
          before,
          after: null,
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('returns 404 for an unknown mapping', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/ocpi/tariff-mappings/9',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
    });
  });
});
