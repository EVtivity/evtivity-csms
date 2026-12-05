// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const USER_ID = 'usr_000000000001';
const ROLE_ID = 'rol_000000000001';

const { mocks, published } = vi.hoisted(() => {
  class Limit extends Error {}
  class KeyTaken extends Error {}
  class NotFound extends Error {}
  class SystemDoc extends Error {}
  class Order extends Error {}
  return {
    published: [] as Array<{ channel: string; message: string }>,
    mocks: {
      Limit,
      KeyTaken,
      NotFound,
      SystemDoc,
      Order,
      create: vi.fn(),
      reorder: vi.fn(),
      archive: vi.fn(),
      unarchive: vi.fn(),
      clearCache: vi.fn(),
    },
  };
});

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLegalDocument: mocks.create,
  reorderLegalDocuments: mocks.reorder,
  archiveLegalDocument: mocks.archive,
  unarchiveLegalDocument: mocks.unarchive,
  clearLegalVersionsCache: mocks.clearCache,
  LegalDocumentLimitError: mocks.Limit,
  LegalDocumentKeyTakenError: mocks.KeyTaken,
  LegalDocumentNotFoundError: mocks.NotFound,
  LegalDocumentSystemError: mocks.SystemDoc,
  LegalDocumentOrderError: mocks.Order,
}));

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
        await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
      }
    },
  requestHasPermission: vi.fn(async () => true),
}));

vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);

import { setPubSub } from '@evtivity/lib/pubsub-instance';
import { registerAuth } from '../plugins/auth.js';
import { legalDocumentSetRoutes } from '../routes/legal-document-set.js';
import { resetSiteAccessMock, setMockUserSiteIds } from './helpers/site-access-mock.js';

describe('legal document set routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    setPubSub({
      publish: async (channel: string, message: string) => {
        published.push({ channel, message });
      },
      subscribe: async () => ({ unsubscribe: async () => undefined }),
      close: async () => undefined,
    });
    app = Fastify();
    await registerAuth(app);
    await app.register(legalDocumentSetRoutes);
    await app.ready();
    token = app.jwt.sign({ userId: USER_ID, roleId: ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    resetSiteAccessMock();
    published.length = 0;
    mocks.create.mockReset();
    mocks.reorder.mockReset();
    mocks.archive.mockReset();
    mocks.unarchive.mockReset();
    mocks.create.mockResolvedValue({ id: 'ldc_rules', key: 'charging-rules', sortOrder: 2 });
  });

  function inject(method: 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) {
    return app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  const ANNOUNCED = [
    { channel: 'cache_invalidate', message: JSON.stringify({ kind: 'legal_documents' }) },
  ];

  describe('POST /legal-documents', () => {
    it('creates a Show Only document through the writer and tells every process', async () => {
      const res = await inject('POST', '/legal-documents', {
        key: 'charging-rules',
        names: { en: 'Charging Rules', de: 'Laderegeln' },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({
        id: 'ldc_rules',
        key: 'charging-rules',
        names: { en: 'Charging Rules', de: 'Laderegeln' },
        requirement: 'none',
        sortOrder: 2,
      });
      expect(mocks.create).toHaveBeenCalledWith({
        key: 'charging-rules',
        names: { en: 'Charging Rules', de: 'Laderegeln' },
        actor: expect.objectContaining({ actor: 'operator', actorUserId: USER_ID }),
      });
      expect(published).toEqual(ANNOUNCED);
    });

    it('refuses a key that is not a lower-case slug and names in no language', async () => {
      for (const key of ['Charging Rules', 'rules--x', '9rules', 'a']) {
        const res = await inject('POST', '/legal-documents', { key, names: { en: 'R' } });
        expect(res.statusCode).toBe(400);
      }
      for (const names of [{}, { en: '  ', de: '' }]) {
        const noName = await inject('POST', '/legal-documents', { key: 'charging-rules', names });
        expect(noName.statusCode).toBe(400);
        expect(noName.json()).toMatchObject({
          code: 'VALIDATION_ERROR',
          details: { problems: ['name_required'] },
        });
      }
      expect(mocks.create).not.toHaveBeenCalled();
    });

    it('creates a document with only a German name', async () => {
      const res = await inject('POST', '/legal-documents', {
        key: 'hausordnung',
        names: { de: 'Hausordnung' },
      });
      expect(res.statusCode).toBe(201);
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'hausordnung', names: { de: 'Hausordnung' } }),
      );
    });

    it('answers 400 LEGAL_DOCUMENT_LIMIT with the limit when 20 documents are active', async () => {
      mocks.create.mockRejectedValue(new mocks.Limit('limit'));
      const res = await inject('POST', '/legal-documents', {
        key: 'charging-rules',
        names: { en: 'Charging Rules' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_LIMIT', details: { limit: 20 } });
      expect(published).toEqual([]);
    });

    it('answers 400 key_taken for a key another document holds', async () => {
      mocks.create.mockRejectedValue(new mocks.KeyTaken('taken'));
      const res = await inject('POST', '/legal-documents', {
        key: 'terms_of_service',
        names: { en: 'Terms' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { problems: ['key_taken'] },
      });
    });

    it('answers 400 key_reserved naming the key for a system page path (case 690)', async () => {
      for (const key of ['terms-of-service', 'privacy-policy']) {
        const res = await inject('POST', '/legal-documents', {
          key,
          names: { en: 'Terms of Service' },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({
          code: 'VALIDATION_ERROR',
          details: { problems: ['key_reserved'] },
        });
        expect(res.json().error).toContain(key);
      }
      expect(mocks.create).not.toHaveBeenCalled();
      expect(published).toEqual([]);
    });

    it('answers a site-restricted user 404 before any write', async () => {
      setMockUserSiteIds(['sit_a']);
      const res = await inject('POST', '/legal-documents', {
        key: 'charging-rules',
        names: { en: 'Charging Rules' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('NOT_FOUND');
      expect(mocks.create).not.toHaveBeenCalled();
    });
  });

  describe('PUT /legal-documents/order', () => {
    it('reorders through the writer and announces a change', async () => {
      mocks.reorder.mockResolvedValue({ changed: true });
      const keys = ['privacy_policy', 'terms_of_service', 'charging-rules'];
      const res = await inject('PUT', '/legal-documents/order', { keys });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ changed: true });
      expect(mocks.reorder).toHaveBeenCalledWith(
        keys,
        expect.objectContaining({ actor: 'operator' }),
      );
      expect(published).toEqual(ANNOUNCED);
    });

    it('answers 400 when the order does not list every active document once', async () => {
      mocks.reorder.mockRejectedValue(new mocks.Order('order'));
      const res = await inject('PUT', '/legal-documents/order', { keys: ['privacy_policy'] });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(published).toEqual([]);
    });
  });

  describe('POST /legal-documents/:key/archive and unarchive', () => {
    it('archives a document an operator added and announces it', async () => {
      mocks.archive.mockResolvedValue({ changed: true });
      const res = await inject('POST', '/legal-documents/charging-rules/archive');
      expect(res.statusCode).toBe(200);
      expect(mocks.archive).toHaveBeenCalledWith(
        'charging-rules',
        expect.objectContaining({ actor: 'operator' }),
      );
      expect(published).toEqual(ANNOUNCED);
    });

    it('answers 400 LEGAL_DOCUMENT_SYSTEM for a system document', async () => {
      mocks.archive.mockRejectedValue(new mocks.SystemDoc('system'));
      const res = await inject('POST', '/legal-documents/privacy_policy/archive');
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_SYSTEM' });
      expect(published).toEqual([]);
    });

    it('answers 404 LEGAL_DOCUMENT_NOT_FOUND for an unknown key', async () => {
      mocks.archive.mockRejectedValue(new mocks.NotFound('missing'));
      const res = await inject('POST', '/legal-documents/cookie-policy/archive');
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_NOT_FOUND' });
    });

    it('announces nothing when the document was already archived', async () => {
      mocks.archive.mockResolvedValue({ changed: false });
      await inject('POST', '/legal-documents/charging-rules/archive');
      expect(published).toEqual([]);
    });

    it('brings a document back, or answers 400 LEGAL_DOCUMENT_LIMIT at the limit', async () => {
      mocks.unarchive.mockResolvedValueOnce({ changed: true });
      const ok = await inject('POST', '/legal-documents/charging-rules/unarchive');
      expect(ok.statusCode).toBe(200);
      expect(published).toEqual(ANNOUNCED);
      mocks.unarchive.mockRejectedValueOnce(new mocks.Limit('limit'));
      const full = await inject('POST', '/legal-documents/charging-rules/unarchive');
      expect(full.statusCode).toBe(400);
      expect(full.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_LIMIT' });
    });
  });
});
