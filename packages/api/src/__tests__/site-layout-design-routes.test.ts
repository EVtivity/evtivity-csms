// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import { WorkGateTimeoutError } from '../lib/work-gate.js';
import Fastify from 'fastify';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

const SITE = 'sit_000000000001';
const PLAN = 'sfp_abcdefghij12';
const FILE = '11111111-2222-4333-8444-555555555555';

const h = vi.hoisted(() => {
  class SiteLayoutDesignStaleError extends Error {
    constructor(
      readonly currentRevision: number,
      readonly unreadable = false,
    ) {
      super(`stale at ${String(currentRevision)}`);
    }
  }
  class SiteLayoutDesignInvalidError extends Error {
    constructor(
      readonly field: string,
      readonly detail: string,
      readonly details?: Readonly<Record<string, unknown>>,
    ) {
      super(`Invalid site layout design (${field}): ${detail}`);
    }
  }
  class SiteLayoutFloorPlanCapError extends Error {
    constructor(readonly cap: number) {
      super(`cap ${String(cap)}`);
    }
  }
  return {
    SiteLayoutDesignStaleError,
    SiteLayoutDesignInvalidError,
    SiteLayoutFloorPlanCapError,
    countSiteLayoutFloorPlans: vi.fn(),
    confirmSiteLayoutFloorPlan: vi.fn(),
    selectResults: [] as unknown[][],
    readSiteLayoutDesign: vi.fn(),
    readSiteLayoutFloorPlan: vi.fn(),
    recordSiteLayoutFloorPlan: vi.fn(),
    saveSiteLayoutDesign: vi.fn(),
    setSiteType: vi.fn(),
    writeAudit: vi.fn(),
    getUserSiteIds: vi.fn(),
    getObjectStorage: vi.fn(),
    finalizeUpload: vi.fn(),
    createUpload: vi.fn(),
    getDownloadUrl: vi.fn(),
  };
});

function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'where', 'orderBy', 'limit', 'innerJoin', 'leftJoin']) {
    chain[m] = vi.fn(() => chain);
  }
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) =>
    Promise.resolve(h.selectResults.shift() ?? []).then(resolve, reject);
  return chain;
}

const announceSiteChanged = vi.hoisted(() => vi.fn());
vi.mock('../lib/site-events.js', () => ({ announceSiteChanged }));
vi.mock('../middleware/rbac.js', () => ({
  authorize:
    (...perms: string[]) =>
    async (
      request: { jwtVerify: () => Promise<void>; user: { perms?: string[] } },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
        return;
      }
      const held = request.user.perms ?? [];
      if (!perms.every((p) => held.includes(p))) {
        await reply
          .status(403)
          .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
      }
    },
  requestHasPermission: (request: { user: { perms?: string[] } }, permission: string) =>
    Promise.resolve((request.user.perms ?? []).includes(permission)),
  invalidatePermissionCache: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({ tx: true })),
  },
  writeAudit: h.writeAudit,
  siteAuditLog: { name: 'site_audit_log' },
  sites: { id: 'sites.id' },
  users: { firstName: 'first', lastName: 'last' },
  pgErrorCode: (err: unknown) => (err as { code?: string }).code,
  PG_FOREIGN_KEY_VIOLATION: '23503',
  confirmSiteLayoutFloorPlan: h.confirmSiteLayoutFloorPlan,
  countSiteLayoutFloorPlans: h.countSiteLayoutFloorPlans,
  readSiteLayoutDesign: h.readSiteLayoutDesign,
  readSiteLayoutFloorPlan: h.readSiteLayoutFloorPlan,
  saveSiteLayoutDesign: h.saveSiteLayoutDesign,
  setSiteType: h.setSiteType,
  SiteLayoutDesignStaleError: h.SiteLayoutDesignStaleError,
  SiteLayoutDesignInvalidError: h.SiteLayoutDesignInvalidError,
  SiteLayoutFloorPlanCapError: h.SiteLayoutFloorPlanCapError,
  SITE_LAYOUT_DESIGN_MAX_REVISION: 2147483647,
  SITE_LAYOUT_FLOOR_PLAN_CAP: 20,
  withoutPowerEquipment: (design: object) => ({ ...design, cut: true }),
}));

vi.mock('drizzle-orm', () => ({ eq: vi.fn() }));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: h.getUserSiteIds,
  invalidateSiteAccessCache: vi.fn(),
}));

vi.mock('../lib/user-management-scope.js', () => ({
  visibleUserIds: (_ids: string[], viewer: string, siteIds: string[] | null) =>
    Promise.resolve(siteIds == null ? null : new Set([viewer])),
}));

vi.mock('../services/storage.service.js', () => ({
  getObjectStorage: h.getObjectStorage,
  buildSiteFloorPlanQuarantineKey: (siteId: string, fileId: string, fileName: string) =>
    `ai-uploads/quarantine/sites/${siteId}/floor-plans/${fileId}/${fileName}`,
  buildSiteFloorPlanS3Key: (siteId: string, fileId: string, fileName: string) =>
    `sites/${siteId}/floor-plans/${fileId}-${fileName}`,
  QUARANTINE_PREFIX: 'ai-uploads/quarantine/',
}));

vi.mock('../services/ai/attachments/upload-flow.js', () => ({
  finalizeUpload: h.finalizeUpload,
  displayFileName: (fileName: string) => fileName,
}));

import { registerAuth } from '../plugins/auth.js';
import type { JwtPayload } from '../plugins/auth.js';
import { siteLayoutDesignRoutes } from '../routes/site-layout-design.js';

const DESIGN = {
  v: 1,
  floors: [
    {
      id: 'f1',
      name: 'Ground',
      level: 0,
      facingDeg: 0,
      elements: [],
      equipment: [],
      evseSpaces: [],
      plan: null,
    },
  ],
};

const storage = {
  bucket: 'bucket',
  createUpload: h.createUpload,
  getDownloadUrl: h.getDownloadUrl,
  deleteObject: vi.fn(),
};

const planRow = {
  id: PLAN,
  siteId: SITE,
  s3Key: `sites/${SITE}/floor-plans/${FILE}-plan.png`,
  s3Bucket: 'bucket',
  fileName: 'plan.png',
  fileSize: 900,
  contentType: 'image/png',
  uploadedBy: 'usr_1',
  createdAt: new Date('2026-12-17T10:00:00Z'),
};

describe('site layout design routes', () => {
  let app: FastifyInstance;
  let writer: string;
  let reader: string;
  let siteUser: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    await app.register(async (instance) => {
      siteLayoutDesignRoutes(instance);
    });
    await app.ready();
    // The mocked authorize reads the permissions from the token.
    const sign = (payload: Record<string, unknown>): string =>
      app.jwt.sign(payload as unknown as JwtPayload);
    writer = sign({ userId: 'usr_1', roleId: 'r', perms: ['sites:read', 'sites:write'] });
    siteUser = sign({ userId: 'usr_3', roleId: 'r', perms: ['sites:read'] });
    reader = sign({ userId: 'usr_2', roleId: 'r', perms: ['sites:read', 'loadManagement:read'] });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    h.selectResults = [];
    h.getUserSiteIds.mockResolvedValue(null);
    h.getObjectStorage.mockResolvedValue(storage);
    h.writeAudit.mockResolvedValue(undefined);
    h.countSiteLayoutFloorPlans.mockResolvedValue(0);
    storage.deleteObject.mockResolvedValue(undefined);
    // The writer's confirm without its lock: an existing row, else store and record.
    h.confirmSiteLayoutFloorPlan.mockImplementation(
      async (
        _db: unknown,
        input: { siteId: string; s3Key: string },
        store: () => Promise<unknown>,
      ) => {
        const existing = h.selectResults.shift()?.[0];
        if (existing != null) return { row: existing, created: false };
        const values = await store();
        return {
          row: await h.recordSiteLayoutFloorPlan({ tx: true }, { ...(values as object), ...input }),
          created: true,
        };
      },
    );
  });

  const inject = (
    token: string,
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    payload?: unknown,
  ): Promise<LightMyRequestResponse> =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
    });

  describe('permissions and site access', () => {
    it('refuses a save, an upload URL and a confirm without sites:write', async () => {
      const put = await inject(reader, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 0,
        document: DESIGN,
      });
      const upload = await inject(
        reader,
        'POST',
        `/sites/${SITE}/layout-design/floor-plans/upload-url`,
        {
          fileName: 'plan.png',
          contentType: 'image/png',
          fileSize: 10,
        },
      );
      expect(put.statusCode).toBe(403);
      expect(upload.statusCode).toBe(403);
      expect(h.saveSiteLayoutDesign).not.toHaveBeenCalled();
    });

    it('answers 404 SITE_NOT_FOUND for a site outside the caller scope, before any read', async () => {
      h.getUserSiteIds.mockResolvedValue(['sit_other0000001']);
      for (const [method, url, body] of [
        ['GET', `/sites/${SITE}/layout-design`, undefined],
        ['PUT', `/sites/${SITE}/layout-design`, { revision: 0, document: DESIGN }],
        [
          'POST',
          `/sites/${SITE}/layout-design/floor-plans/upload-url`,
          { fileName: 'plan.png', contentType: 'image/png', fileSize: 10 },
        ],
        ['GET', `/sites/${SITE}/layout-design/floor-plans/${PLAN}/download-url`, undefined],
      ] as const) {
        const res = await inject(writer, method, url, body);
        expect(res.statusCode, url).toBe(404);
        expect(res.json()).toMatchObject({ code: 'SITE_NOT_FOUND' });
      }
      expect(h.readSiteLayoutDesign).not.toHaveBeenCalled();
      expect(h.saveSiteLayoutDesign).not.toHaveBeenCalled();
      expect(h.readSiteLayoutFloorPlan).not.toHaveBeenCalled();
      expect(h.createUpload).not.toHaveBeenCalled();
    });

    it('answers 404 for a missing site before the writer runs', async () => {
      h.selectResults = [[]];
      const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 0,
        document: DESIGN,
      });
      expect(res.statusCode).toBe(404);
      expect(h.saveSiteLayoutDesign).not.toHaveBeenCalled();
    });
  });

  describe('GET /sites/:id/layout-design', () => {
    it('answers revision 0 and no document for a site without a design', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.readSiteLayoutDesign.mockResolvedValue(null);
      const res = await inject(reader, 'GET', `/sites/${SITE}/layout-design`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ revision: 0, document: null, updatedAt: null, updatedBy: null });
    });

    it('returns the stored design with who saved it, keeping unreadable elements', async () => {
      const newer = { id: 'n1', kind: 'parking_space', v: 99, glow: true };
      h.selectResults = [[{ id: SITE }], [{ firstName: 'Ada', lastName: 'Lovelace' }]];
      h.readSiteLayoutDesign.mockResolvedValue({
        siteId: SITE,
        revision: 3,
        document: { ...DESIGN, floors: [{ ...DESIGN.floors[0], elements: [newer] }] },
        updatedBy: 'usr_1',
        updatedAt: new Date('2026-12-17T10:00:00Z'),
      });
      const res = await inject(reader, 'GET', `/sites/${SITE}/layout-design`);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toMatchObject({
        revision: 3,
        updatedAt: '2026-12-17T10:00:00.000Z',
        updatedBy: { id: 'usr_1', name: 'Ada Lovelace' },
      });
      expect(body.document.floors[0].elements).toEqual([newer]);
    });

    it('returns a document it cannot read as stored', async () => {
      h.selectResults = [[{ id: SITE }], []];
      h.readSiteLayoutDesign.mockResolvedValue({
        siteId: SITE,
        revision: 2,
        document: { v: 7, floors: 'future' },
        updatedBy: 'usr_gone',
        updatedAt: new Date('2026-12-17T10:00:00Z'),
      });
      const res = await inject(reader, 'GET', `/sites/${SITE}/layout-design`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        document: { v: 7, floors: 'future' },
        updatedBy: { id: 'usr_gone', name: null },
      });
    });

    it('cuts the power equipment without loadManagement:read, else shows the version only', async () => {
      const read = async (document: object): Promise<unknown> => {
        h.selectResults = [[{ id: SITE }], []];
        h.readSiteLayoutDesign.mockResolvedValue({
          siteId: SITE,
          revision: 2,
          document,
          updatedBy: 'usr_1',
          updatedAt: new Date('2026-12-17T10:00:00Z'),
        });
        const res = await inject(siteUser, 'GET', `/sites/${SITE}/layout-design`);
        expect(res.statusCode).toBe(200);
        return res.json().document;
      };
      expect(await read(DESIGN)).toMatchObject({ cut: true });
      expect(await read({ v: 7, floors: [{ equipment: [{ refId: 'tfm_1' }] }] })).toEqual({ v: 7 });
    });
  });

  describe('PUT /sites/:id/layout-design', () => {
    it('saves in a transaction and audits the revision and counts', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.saveSiteLayoutDesign.mockResolvedValue({
        revision: 4,
        updatedAt: new Date('2026-12-17T10:00:00Z'),
        before: { revision: 3 },
        counts: { floors: 1, elements: 0 },
        retried: false,
        removedFloorPlans: [],
      });
      const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 3,
        document: DESIGN,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ revision: 4, updatedAt: '2026-12-17T10:00:00.000Z' });
      expect(h.saveSiteLayoutDesign).toHaveBeenCalledWith(
        { tx: true },
        // The writer here has no loadManagement:read.
        {
          siteId: SITE,
          revision: 3,
          document: DESIGN,
          userId: 'usr_1',
          equipmentHidden: true,
        },
      );
      expect(h.writeAudit).toHaveBeenCalledTimes(1);
      expect(h.writeAudit.mock.calls[0]?.[1]).toMatchObject({
        entityId: SITE,
        action: 'updated',
        actorUserId: 'usr_1',
        before: { layoutDesign: { revision: 3 } },
        after: { layoutDesign: { revision: 4, floors: 1, elements: 0 } },
      });
    });

    it.each([
      ['depot', 'depot'],
      ['multifamily', 'custom'],
    ])('gives the site the type of a %s design, in the same transaction', async (type, stored) => {
      h.selectResults = [[{ id: SITE }]];
      h.saveSiteLayoutDesign.mockResolvedValue({
        revision: 1,
        updatedAt: new Date('2026-12-17T10:00:00Z'),
        before: null,
        counts: { floors: 1, elements: 0 },
        siteType: type,
        retried: false,
        removedFloorPlans: [],
      });
      h.setSiteType.mockResolvedValue({
        changed: true,
        typeChanged: true,
        before: { siteType: 'parking_lot', chargerPlacement: 'islands' },
        after: { siteType: stored, chargerPlacement: 'islands' },
      });
      announceSiteChanged.mockClear();
      const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 0,
        document: { ...DESIGN, siteType: type },
      });
      expect(res.statusCode).toBe(200);
      expect(announceSiteChanged.mock.calls).toEqual([[SITE]]);
      expect(h.setSiteType).toHaveBeenCalledWith({ tx: true }, SITE, stored);
      expect(h.writeAudit.mock.calls[0]?.[1]).toMatchObject({
        before: { siteType: 'parking_lot' },
        after: { siteType: stored, layoutDesign: { revision: 1 } },
        notes: 'site type changed',
      });
    });

    it('leaves the site type to a design that names none', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.saveSiteLayoutDesign.mockResolvedValue({
        revision: 4,
        updatedAt: new Date('2026-12-17T10:00:00Z'),
        before: { revision: 3 },
        counts: { floors: 1, elements: 0 },
        siteType: null,
        retried: false,
        removedFloorPlans: [],
      });
      await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 3,
        document: DESIGN,
      });
      expect(h.setSiteType).not.toHaveBeenCalled();
    });

    it('writes no second audit row for a retry that already landed', async () => {
      announceSiteChanged.mockClear();
      h.selectResults = [[{ id: SITE }]];
      h.saveSiteLayoutDesign.mockResolvedValue({
        revision: 4,
        updatedAt: new Date('2026-12-17T10:00:00Z'),
        before: { revision: 3 },
        counts: { floors: 1, elements: 0 },
        retried: true,
        removedFloorPlans: [],
      });
      const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 3,
        document: DESIGN,
      });
      expect(res.statusCode).toBe(200);
      expect(h.writeAudit).not.toHaveBeenCalled();
      expect(announceSiteChanged).not.toHaveBeenCalled();
    });

    it('maps a stale save to 409 SITE_LAYOUT_DESIGN_STALE with the current revision', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.saveSiteLayoutDesign.mockRejectedValue(new h.SiteLayoutDesignStaleError(7));
      const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 5,
        document: DESIGN,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        code: 'SITE_LAYOUT_DESIGN_STALE',
        details: { revision: 7 },
      });
      expect(h.writeAudit).not.toHaveBeenCalled();
    });

    it('answers 409 with unreadable for a stored design this release cannot read', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.saveSiteLayoutDesign.mockRejectedValue(new h.SiteLayoutDesignStaleError(7, true));
      const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 7,
        document: DESIGN,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        code: 'SITE_LAYOUT_DESIGN_STALE',
        details: { revision: 7, unreadable: true },
      });
    });

    it('deletes the pictures of the floor plans the save dropped, after the commit', async () => {
      h.selectResults = [[{ id: SITE }]];
      const removed = [
        { s3Key: 'sites/x/floor-plans/a-plan.png', s3Bucket: 'bucket' },
        { s3Key: 'sites/x/floor-plans/b-plan.png', s3Bucket: 'old-bucket' },
      ];
      h.saveSiteLayoutDesign.mockResolvedValue({
        revision: 2,
        updatedAt: new Date('2026-12-17T10:00:00Z'),
        before: { revision: 1 },
        counts: { floors: 1, elements: 0 },
        retried: false,
        removedFloorPlans: removed,
      });
      storage.deleteObject.mockRejectedValueOnce(new Error('S3 down'));
      const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 1,
        document: DESIGN,
      });
      expect(res.statusCode).toBe(200);
      expect(storage.deleteObject.mock.calls).toEqual([
        ['bucket', 'sites/x/floor-plans/a-plan.png'],
        ['old-bucket', 'sites/x/floor-plans/b-plan.png'],
      ]);
    });

    it('maps a refused design to 400 VALIDATION_ERROR with the field', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.saveSiteLayoutDesign.mockRejectedValue(
        new h.SiteLayoutDesignInvalidError('stationStyles', 'the charger style does not fit', {
          stationId: 'sta_1',
          problem: 'kind',
        }),
      );
      const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, {
        revision: 0,
        document: DESIGN,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        field: 'stationStyles',
        details: { stationId: 'sta_1', problem: 'kind' },
      });
    });

    it('refuses a negative revision or a document that is no object at the schema', async () => {
      for (const body of [
        { revision: -1, document: DESIGN },
        { revision: 0, document: 'x' },
        { revision: 0 },
      ]) {
        const res = await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, body);
        expect(res.statusCode).toBe(400);
      }
      expect(h.saveSiteLayoutDesign).not.toHaveBeenCalled();
    });

    it('hands the writer every element field unchanged', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.saveSiteLayoutDesign.mockResolvedValue({
        revision: 1,
        updatedAt: new Date(),
        before: null,
        counts: { floors: 1, elements: 1 },
        retried: false,
        removedFloorPlans: [],
      });
      const element = { id: 'e1', kind: 'parking_space', v: 1, extra: { a: 1 } };
      const document = { ...DESIGN, floors: [{ ...DESIGN.floors[0], elements: [element] }] };
      await inject(writer, 'PUT', `/sites/${SITE}/layout-design`, { revision: 0, document });
      expect(h.saveSiteLayoutDesign.mock.calls[0]?.[1]).toMatchObject({ document });
    });
  });

  describe('floor plan uploads', () => {
    const uploadUrl = `/sites/${SITE}/layout-design/floor-plans/upload-url`;

    it('refuses SVG, GIF and a file over 25 MB at the schema', async () => {
      for (const body of [
        { fileName: 'a.svg', contentType: 'image/svg+xml', fileSize: 10 },
        { fileName: 'a.gif', contentType: 'image/gif', fileSize: 10 },
        { fileName: 'a.png', contentType: 'image/png', fileSize: 25 * 1024 * 1024 + 1 },
      ]) {
        const res = await inject(writer, 'POST', uploadUrl, body);
        expect(res.statusCode, body.contentType).toBe(400);
      }
      expect(h.createUpload).not.toHaveBeenCalled();
    });

    it('issues a quarantine upload bound to the site', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.createUpload.mockResolvedValue({ method: 'POST', url: 'https://s3/u', fields: {} });
      const res = await inject(writer, 'POST', uploadUrl, {
        fileName: 'plan.png',
        contentType: 'image/png',
        fileSize: 25 * 1024 * 1024,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().s3Key).toMatch(
        new RegExp(`^ai-uploads/quarantine/sites/${SITE}/floor-plans/[0-9a-f-]{36}/plan\\.png$`),
      );
    });

    it('refuses an upload URL when the site holds its most floor plans', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.countSiteLayoutFloorPlans.mockResolvedValue(20);
      const res = await inject(writer, 'POST', uploadUrl, {
        fileName: 'plan.png',
        contentType: 'image/png',
        fileSize: 10,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        field: 'floorPlans',
        details: { cap: 20 },
      });
      expect(h.createUpload).not.toHaveBeenCalled();
    });

    it('answers 400 STORAGE_NOT_CONFIGURED without storage', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.getObjectStorage.mockResolvedValue(null);
      const res = await inject(writer, 'POST', uploadUrl, {
        fileName: 'plan.png',
        contentType: 'image/png',
        fileSize: 10,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'STORAGE_NOT_CONFIGURED' });
    });

    const confirm = (s3Key: string): Record<string, unknown> => ({
      fileName: 'plan.png',
      fileSize: 900,
      contentType: 'image/png',
      s3Key,
      s3Bucket: 'bucket',
    });
    const ownKey = `ai-uploads/quarantine/sites/${SITE}/floor-plans/${FILE}/plan.png`;

    it("refuses another site's quarantine key", async () => {
      h.selectResults = [[{ id: SITE }]];
      const res = await inject(
        writer,
        'POST',
        `/sites/${SITE}/layout-design/floor-plans`,
        confirm(`ai-uploads/quarantine/sites/sit_other0000001/floor-plans/${FILE}/plan.png`),
      );
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(h.finalizeUpload).not.toHaveBeenCalled();
    });

    it('stores, records and audits a confirmed floor plan', async () => {
      h.selectResults = [[{ id: SITE }], []];
      h.finalizeUpload.mockResolvedValue({ bytes: Buffer.alloc(900), contentType: 'image/png' });
      h.recordSiteLayoutFloorPlan.mockResolvedValue(planRow);
      const res = await inject(
        writer,
        'POST',
        `/sites/${SITE}/layout-design/floor-plans`,
        confirm(ownKey),
      );
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ id: PLAN, siteId: SITE, contentType: 'image/png' });
      expect(res.json()).not.toHaveProperty('s3Key');
      // The upload stays until the row exists, for a second confirm at once.
      expect(h.finalizeUpload.mock.calls[0]?.[0]).toMatchObject({ keepUpload: true });
      expect(storage.deleteObject.mock.calls).toEqual([['bucket', ownKey]]);
      expect(h.finalizeUpload.mock.calls[0]?.[0]).toMatchObject({
        quarantineKey: ownKey,
        cleanKey: `sites/${SITE}/floor-plans/${FILE}-plan.png`,
        acceptTypes: ['image/png', 'image/jpeg', 'image/webp'],
        image: { maxEdgePx: 4096, square: false },
      });
      expect(h.confirmSiteLayoutFloorPlan.mock.calls[0]?.[1]).toEqual({
        siteId: SITE,
        s3Key: `sites/${SITE}/floor-plans/${FILE}-plan.png`,
      });
      expect(h.writeAudit.mock.calls[0]?.[1]).toMatchObject({
        entityId: SITE,
        action: 'updated',
        after: { layoutFloorPlan: { id: PLAN, fileName: 'plan.png', fileSize: 900 } },
      });
    });

    it('refuses a new floor plan on a site that holds its most', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.confirmSiteLayoutFloorPlan.mockRejectedValue(new h.SiteLayoutFloorPlanCapError(20));
      const res = await inject(
        writer,
        'POST',
        `/sites/${SITE}/layout-design/floor-plans`,
        confirm(ownKey),
      );
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR', field: 'floorPlans' });
      expect(h.writeAudit).not.toHaveBeenCalled();
    });

    it('removes the stored picture when another one took the last place meanwhile', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.finalizeUpload.mockResolvedValue({ bytes: Buffer.alloc(900), contentType: 'image/png' });
      h.confirmSiteLayoutFloorPlan.mockImplementation(
        async (_db: unknown, _input: unknown, store: () => Promise<unknown>) => {
          await store();
          throw new h.SiteLayoutFloorPlanCapError(20);
        },
      );
      const url = `/sites/${SITE}/layout-design/floor-plans`;
      expect((await inject(writer, 'POST', url, confirm(ownKey))).statusCode).toBe(400);
      expect(storage.deleteObject.mock.calls).toEqual([
        ['bucket', `sites/${SITE}/floor-plans/${FILE}-plan.png`],
      ]);
    });

    it('answers 503 and keeps the upload when other pictures take too long', async () => {
      h.selectResults = [[{ id: SITE }]];
      h.confirmSiteLayoutFloorPlan.mockRejectedValue(new WorkGateTimeoutError(30_000));
      const url = `/sites/${SITE}/layout-design/floor-plans`;
      const res = await inject(writer, 'POST', url, confirm(ownKey));
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ code: 'FLOOR_PLAN_BUSY' });
      expect(storage.deleteObject).not.toHaveBeenCalled();
      expect(h.writeAudit).not.toHaveBeenCalled();
    });

    it('returns the stored row for a retried confirm without a second audit', async () => {
      h.selectResults = [[{ id: SITE }], [planRow]];
      const res = await inject(
        writer,
        'POST',
        `/sites/${SITE}/layout-design/floor-plans`,
        confirm(ownKey),
      );
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ id: PLAN });
      expect(h.finalizeUpload).not.toHaveBeenCalled();
      expect(h.writeAudit).not.toHaveBeenCalled();
    });
  });

  describe('GET floor plan download-url', () => {
    const url = `/sites/${SITE}/layout-design/floor-plans/${PLAN}/download-url`;

    it("answers 404 IMAGE_NOT_FOUND for a plan that is not the site's", async () => {
      h.selectResults = [[{ id: SITE }]];
      h.readSiteLayoutFloorPlan.mockResolvedValue(null);
      const res = await inject(reader, 'GET', url);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'IMAGE_NOT_FOUND' });
      expect(h.readSiteLayoutFloorPlan).toHaveBeenCalledWith(expect.anything(), SITE, PLAN);
      expect(h.getDownloadUrl).not.toHaveBeenCalled();
    });

    it('serves a stored raster inline and anything else as an attachment', async () => {
      h.getDownloadUrl.mockResolvedValue('https://s3/d');
      h.selectResults = [[{ id: SITE }], [{ id: SITE }]];
      h.readSiteLayoutFloorPlan.mockResolvedValueOnce(planRow);
      h.readSiteLayoutFloorPlan.mockResolvedValueOnce({ ...planRow, contentType: 'image/svg+xml' });
      expect((await inject(reader, 'GET', url)).json()).toEqual({ downloadUrl: 'https://s3/d' });
      await inject(reader, 'GET', url);
      expect(h.getDownloadUrl.mock.calls[0]?.[2]).toEqual({
        fileName: 'plan.png',
        contentType: 'image/png',
        disposition: 'inline',
      });
      expect(h.getDownloadUrl.mock.calls[1]?.[2]).toEqual({
        fileName: 'plan.png',
        contentType: 'application/octet-stream',
      });
    });
  });
});
