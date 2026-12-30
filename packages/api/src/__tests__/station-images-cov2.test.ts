// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const VALID_STATION_ID = 'sta_000000000001';

// -- DB mock helpers --

let dbResults: (unknown[] | Error)[] = [];
let dbCallIndex = 0;

function setupDbResults(...results: (unknown[] | Error)[]) {
  dbResults = results;
  dbCallIndex = 0;
}

function makeChain() {
  const chain: Record<string, unknown> = {};
  const methods = [
    'for',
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
    'onConflictDoNothing',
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
      if (r instanceof Error) return Promise.reject(r).then(resolve, reject);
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

/** The updates of the transactions of a test. */
const { txUpdates } = vi.hoisted(() => ({
  txUpdates: [] as { set: ReturnType<typeof vi.fn> }[],
}));

vi.mock('@evtivity/database', () => {
  const makeTxStub = () => ({
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => {
      const chain = makeChain();
      txUpdates.push(chain as { set: ReturnType<typeof vi.fn> });
      return chain;
    }),
    delete: vi.fn(() => makeChain()),
  });
  return {
    db: {
      select: vi.fn(() => makeChain()),
      insert: vi.fn(() => makeChain()),
      update: vi.fn(() => makeChain()),
      delete: vi.fn(() => makeChain()),
      execute: vi.fn(() => Promise.resolve([])),
      transaction: vi.fn(async (cb: (tx: ReturnType<typeof makeTxStub>) => Promise<unknown>) =>
        cb(makeTxStub()),
      ),
    },
    stationImages: {},
    chargingStations: {},
    writeAudit: vi.fn().mockResolvedValue(undefined),
    pgErrorCode: (err: unknown) => (err as { code?: string }).code,
    PG_FOREIGN_KEY_VIOLATION: '23503',
    siteAuditLog: {},
    stationAuditLog: {},
    driverAuditLog: {},
    fleetAuditLog: {},
    userAuditLog: {},
    vehicleAuditLog: {},
    supportCaseAuditLog: {},
    ocpiPartnerAuditLog: {},
    certificateAuditLog: {},
    roleAuditLog: {},
    apiKeyAuditLog: {},
    settingAuditLog: {},
    smartChargingTemplateAuditLog: {},
    configTemplateAuditLog: {},
    firmwareCampaignAuditLog: {},
    stationImageAuditLog: {},
    localAuthListAuditLog: {},
  };
});

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  notInArray: vi.fn(),
  isNull: vi.fn(),
  inArray: vi.fn(),
}));

// -- Storage mock --

const mockGetObjectStorage = vi.fn();
const mockGenerateDownloadUrl = vi.fn();
const mockDeleteObject = vi.fn();
const mockGenerateUploadPost = vi.fn();
const mockFinalizeUpload = vi.fn();

vi.mock('../services/ai/attachments/upload-flow.js', () => ({
  finalizeUpload: (...args: unknown[]) => mockFinalizeUpload(...args),
  displayFileName: (fileName: string) => fileName,
}));

vi.mock('../services/storage.service.js', () => ({
  getObjectStorage: (...args: unknown[]) => mockGetObjectStorage(...args),
  buildStationImageS3Key: (stationId: string, fileId: string, fileName: string) =>
    `stations/${stationId}/${fileId}-${fileName}`,
  buildStationImageQuarantineKey: (stationId: string, fileId: string, fileName: string) =>
    `ai-uploads/quarantine/stations/${stationId}/${fileId}/${fileName}`,
  QUARANTINE_PREFIX: 'ai-uploads/quarantine/',
}));

/** A configured storage whose calls go to the mocks above. */
function fakeStorage(bucket: string) {
  return {
    bucket,
    createUpload: (...args: unknown[]) => mockGenerateUploadPost(...args),
    getDownloadUrl: (...args: unknown[]) => mockGenerateDownloadUrl(...args),
    deleteObject: (...args: unknown[]) => mockDeleteObject(...args),
  };
}

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
  invalidateSiteAccessCache: vi.fn(),
  checkStationSiteAccess: vi.fn().mockResolvedValue(true),
}));

import { registerAuth } from '../plugins/auth.js';
import { stationImageRoutes } from '../routes/station-images.js';
import { checkStationSiteAccess } from '../lib/site-access.js';
import { db, writeAudit } from '@evtivity/database';

const IMAGE = {
  id: 5,
  stationId: VALID_STATION_ID,
  fileName: 'photo.jpg',
  fileSize: 1000,
  contentType: 'image/jpeg',
  s3Key: 'stations/sta_000000000001/k.jpg',
  s3Bucket: 'bucket-a',
  caption: null,
  tags: [],
  isDriverVisible: false,
  isMainImage: false,
  sortOrder: 1,
  uploadedBy: 'test-id',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const confirmBody = {
  fileName: 'photo.jpg',
  fileSize: 1000,
  contentType: 'image/jpeg',
  s3Key:
    'ai-uploads/quarantine/stations/sta_000000000001/0b6f7c1e-8a52-4c34-9f1d-3d0e5a6b7c8d/photo.jpg',
  s3Bucket: 'bucket-a',
};

describe('Station image routes (site scope and edge cases)', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    await app.register(async (instance) => {
      stationImageRoutes(instance);
    });
    await app.ready();
    token = app.jwt.sign({ userId: 'test-id', roleId: 'test-role' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    txUpdates.length = 0;
    setupDbResults();
    vi.mocked(checkStationSiteAccess).mockResolvedValue(true);
    mockGetObjectStorage.mockResolvedValue(null);
    mockDeleteObject.mockResolvedValue(undefined);
    mockFinalizeUpload.mockResolvedValue({
      ok: true,
      bytes: Buffer.alloc(900),
      contentType: 'image/jpeg',
      kind: 'image',
      width: 10,
      height: 10,
    });
  });

  const headers = () => ({ authorization: `Bearer ${token}` });

  describe('station outside the user site scope', () => {
    beforeEach(() => {
      vi.mocked(checkStationSiteAccess).mockResolvedValue(false);
    });

    it('list answers 404 without querying images', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/images`,
        headers: headers(),
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'STATION_NOT_FOUND' });
      expect(db.select).not.toHaveBeenCalled();
    });

    it.each([
      [
        'POST',
        `/stations/${VALID_STATION_ID}/images/upload-url`,
        { fileName: 'a.jpg', contentType: 'image/jpeg', fileSize: 10 },
      ],
      ['POST', `/stations/${VALID_STATION_ID}/images`, confirmBody],
      ['PATCH', `/stations/${VALID_STATION_ID}/images/5`, { caption: 'x' }],
      ['DELETE', `/stations/${VALID_STATION_ID}/images/5`, undefined],
      ['GET', `/stations/${VALID_STATION_ID}/images/5/download-url`, undefined],
      ['PATCH', `/stations/${VALID_STATION_ID}/images/reorder`, { imageIds: [1, 2] }],
      ['POST', `/stations/${VALID_STATION_ID}/images/5/set-main`, undefined],
    ] as const)('%s %s returns 404 STATION_NOT_FOUND', async (method, url, payload) => {
      const res = await app.inject({
        method,
        url,
        headers: headers(),
        ...(payload !== undefined ? { payload } : {}),
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      expect(db.update).not.toHaveBeenCalled();
      expect(db.insert).not.toHaveBeenCalled();
      expect(db.delete).not.toHaveBeenCalled();
      expect(mockGetObjectStorage).not.toHaveBeenCalled();
    });
  });

  describe('confirm upload object checks', () => {
    beforeEach(() => {
      mockGetObjectStorage.mockResolvedValue(fakeStorage('bucket-a'));
    });

    it('returns 400 STORAGE_NOT_CONFIGURED without a configured bucket', async () => {
      mockGetObjectStorage.mockResolvedValue(null);
      const res = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/images`,
        headers: headers(),
        payload: confirmBody,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('STORAGE_NOT_CONFIGURED');
      expect(db.insert).not.toHaveBeenCalled();
    });

    it.each([
      ['another bucket', { s3Bucket: 'bucket-b' }],
      [
        'another station key',
        {
          s3Key:
            'ai-uploads/quarantine/stations/sta_000000000002/0b6f7c1e-8a52-4c34-9f1d-3d0e5a6b7c8d/k.jpg',
        },
      ],
      ['a key outside quarantine', { s3Key: 'stations/sta_000000000001/k.jpg' }],
      ['a key outside stations/', { s3Key: 'invoices/k.pdf' }],
      [
        'a nested key',
        {
          s3Key:
            'ai-uploads/quarantine/stations/sta_000000000001/0b6f7c1e-8a52-4c34-9f1d-3d0e5a6b7c8d/x/k.jpg',
        },
      ],
      ['a bare prefix', { s3Key: 'ai-uploads/quarantine/stations/sta_000000000001/' }],
    ])('rejects %s with 400 and stores nothing', async (_label, override) => {
      const res = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/images`,
        headers: headers(),
        payload: { ...confirmBody, ...override },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
      expect(db.insert).not.toHaveBeenCalled();
      expect(db.update).not.toHaveBeenCalled();
    });

    it('stores the configured bucket', async () => {
      setupDbResults([], [{ maxOrder: 0 }], [IMAGE]);
      const res = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/images`,
        headers: headers(),
        payload: confirmBody,
      });
      expect(res.statusCode).toBe(201);
      const insertChain = vi.mocked(db.insert).mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith(
        expect.objectContaining({
          s3Bucket: 'bucket-a',
          s3Key: 'stations/sta_000000000001/0b6f7c1e-8a52-4c34-9f1d-3d0e5a6b7c8d-photo.jpg',
          fileSize: 900,
          contentType: 'image/jpeg',
        }),
      );
    });
  });

  it('confirm upload maps a foreign key violation to 404 STATION_NOT_FOUND', async () => {
    mockGetObjectStorage.mockResolvedValue(fakeStorage('bucket-a'));
    const fk = Object.assign(new Error('fk'), { code: '23503' });
    setupDbResults([], [{ maxOrder: 2 }], fk);
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${VALID_STATION_ID}/images`,
      headers: headers(),
      payload: confirmBody,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
    expect(writeAudit).not.toHaveBeenCalled();
    // The re-encoded object of the row that was never stored is deleted.
    expect(mockDeleteObject).toHaveBeenCalledWith(
      'bucket-a',
      'stations/sta_000000000001/0b6f7c1e-8a52-4c34-9f1d-3d0e5a6b7c8d-photo.jpg',
    );
  });

  it('confirm upload returns the stored row for a retried key without a second upload', async () => {
    mockGetObjectStorage.mockResolvedValue(fakeStorage('bucket-a'));
    setupDbResults([IMAGE]);
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${VALID_STATION_ID}/images`,
      headers: headers(),
      payload: confirmBody,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ id: IMAGE.id });
    expect(mockFinalizeUpload).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('confirm upload rethrows other insert errors as 500', async () => {
    mockGetObjectStorage.mockResolvedValue(fakeStorage('bucket-a'));
    const other = Object.assign(new Error('deadlock'), { code: '40P01' });
    setupDbResults([], [{ maxOrder: 2 }], other);
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${VALID_STATION_ID}/images`,
      headers: headers(),
      payload: confirmBody,
    });
    expect(res.statusCode).toBe(500);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('confirm upload with isMainImage clears the previous main image first', async () => {
    mockGetObjectStorage.mockResolvedValue(fakeStorage('bucket-a'));
    // no stored row, update (clear main), select max sort, insert
    setupDbResults([], [], [{ maxOrder: 4 }], [{ ...IMAGE, isMainImage: true, sortOrder: 5 }]);
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${VALID_STATION_ID}/images`,
      headers: headers(),
      payload: { ...confirmBody, isMainImage: true },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ id: 5, isMainImage: true, sortOrder: 5 });
    const updateChain = vi.mocked(db.update).mock.results[0]?.value as {
      set: ReturnType<typeof vi.fn>;
    };
    expect(updateChain.set).toHaveBeenCalledWith({ isMainImage: false });
    const insertChain = vi.mocked(db.insert).mock.results[0]?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(insertChain.values).toHaveBeenCalledWith(
      expect.objectContaining({ sortOrder: 5, isMainImage: true, uploadedBy: 'test-id' }),
    );
  });

  describe('PATCH image metadata', () => {
    it('keeps the main image when the new one does not exist', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/images/99`,
        headers: headers(),
        payload: { isMainImage: true },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('IMAGE_NOT_FOUND');
      expect(db.update).not.toHaveBeenCalled();
      expect(txUpdates).toHaveLength(0);
    });

    it('with isMainImage clears other main images and applies every field', async () => {
      // select before, update clear, update returning
      setupDbResults([IMAGE], [], [{ ...IMAGE, isMainImage: true, caption: 'Front' }]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/images/5`,
        headers: headers(),
        payload: {
          isMainImage: true,
          caption: 'Front',
          tags: ['front'],
          isDriverVisible: true,
          sortOrder: 3,
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ isMainImage: true, caption: 'Front' });
      const [clear, apply] = txUpdates;
      expect(clear?.set).toHaveBeenCalledWith({ isMainImage: false });
      expect(apply?.set).toHaveBeenCalledWith({
        caption: 'Front',
        tags: ['front'],
        isDriverVisible: true,
        isMainImage: true,
        sortOrder: 3,
      });
      expect(writeAudit).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ action: 'updated', before: IMAGE }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('with a null caption stores null', async () => {
      setupDbResults([IMAGE], [{ ...IMAGE, caption: null }]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/images/5`,
        headers: headers(),
        payload: { caption: null },
      });
      expect(res.statusCode).toBe(200);
      expect(txUpdates[0]?.set).toHaveBeenCalledWith({ caption: null });
    });

    it('applies the difference to the tags stored now when the caller names what it loaded', async () => {
      setupDbResults([{ ...IMAGE, tags: ['front', 'theirs'] }], [IMAGE]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/images/5`,
        headers: headers(),
        payload: { tags: ['mine'], base: { tags: ['front'] } },
      });
      expect(res.statusCode).toBe(200);
      expect(txUpdates[0]?.set).toHaveBeenCalledWith({ tags: ['theirs', 'mine'] });
    });

    it('with an empty body returns the existing image without updating', async () => {
      setupDbResults([IMAGE]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/images/5`,
        headers: headers(),
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: 5, fileName: 'photo.jpg' });
      expect(db.update).not.toHaveBeenCalled();
      expect(writeAudit).not.toHaveBeenCalled();
    });

    it('with an empty body returns 404 IMAGE_NOT_FOUND for an unknown image', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/images/99`,
        headers: headers(),
        payload: {},
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Image not found', code: 'IMAGE_NOT_FOUND' });
    });

    it('returns 404 IMAGE_NOT_FOUND when the update matches no row', async () => {
      setupDbResults([], []);
      const res = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/images/99`,
        headers: headers(),
        payload: { caption: 'x' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Image not found', code: 'IMAGE_NOT_FOUND' });
      expect(writeAudit).not.toHaveBeenCalled();
    });
  });
});
