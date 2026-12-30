// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const USER_ID = 'usr_000000000001';
const ROLE_ID = 'rol_000000000001';

const { mocks, published } = vi.hoisted(() => {
  class DraftChanged extends Error {
    constructor(readonly draftUpdatedAt: Date | null) {
      super('changed');
    }
  }
  class NotFound extends Error {}
  class SystemDoc extends Error {}
  class Archived extends Error {}
  return {
    published: [] as Array<{ channel: string; message: string }>,
    mocks: {
      DraftChanged,
      NotFound,
      SystemDoc,
      Archived,
      getDocument: vi.fn(),
      update: vi.fn(),
      publish: vi.fn(),
      saveDraft: vi.fn(),
      discardDraft: vi.fn(),
      impact: vi.fn(),
      clearCache: vi.fn(),
      currentVersions: vi.fn(),
      driverAcceptances: vi.fn(),
      selectRows: [] as unknown[],
    },
  };
});

vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    publishLegalDocumentVersion: mocks.publish,
    saveLegalDocumentDraft: mocks.saveDraft,
    discardLegalDocumentDraft: mocks.discardDraft,
    legalPublishImpact: mocks.impact,
    clearLegalVersionsCache: mocks.clearCache,
    LegalDocumentDraftChangedError: mocks.DraftChanged,
    LegalDocumentNotFoundError: mocks.NotFound,
    LegalDocumentSystemError: mocks.SystemDoc,
    LegalDocumentArchivedError: mocks.Archived,
    getLegalDocument: mocks.getDocument,
    updateLegalDocument: mocks.update,
    getCurrentLegalVersions: mocks.currentVersions,
    listDriverLegalAcceptances: mocks.driverAcceptances,
    db: {
      select: vi.fn(() => ({
        from: () => ({ where: () => Promise.resolve(mocks.selectRows) }),
      })),
    },
  };
});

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
import { legalDocumentRoutes } from '../routes/legal-documents.js';
import { resetSiteAccessMock, setMockUserSiteIds } from './helpers/site-access-mock.js';

const VERSION = {
  id: 'ldv_abcdefghijkl',
  documentId: 'ldc_000000000001',
  number: 4,
  texts: { en: '<p>Terms</p>' },
  requiresRenewal: true,
  changeNote: 'New fees',
  publishedByUserId: USER_ID,
  publishedAt: new Date('2026-12-05T09:00:00.000Z'),
};

describe('legal document routes', () => {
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
    await app.register(legalDocumentRoutes);
    await app.ready();
    token = app.jwt.sign({ userId: USER_ID, roleId: ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    resetSiteAccessMock();
    published.length = 0;
    mocks.selectRows = [];
    mocks.publish.mockResolvedValue(VERSION);
    mocks.saveDraft.mockResolvedValue({
      changed: true,
      draftUpdatedAt: new Date('2026-12-05T10:00:00.000Z'),
    });
    mocks.getDocument.mockImplementation(async (key: string) =>
      key === 'cookie_policy'
        ? null
        : {
            id: key === 'charging-rules' ? 'ldc_rules' : 'ldc_000000000002',
            key,
            system: key !== 'charging-rules',
            requirement: 'accept',
          },
    );
    mocks.update.mockResolvedValue({ changed: true });
  });

  function inject(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  }

  describe('POST /legal-documents/:key/versions', () => {
    const body = {
      texts: { en: '<p>Terms</p>', de: '<p>AGB</p>' },
      requiresRenewal: true,
      changeNote: 'New fees',
      baseUpdatedAt: '2026-12-05T08:00:00.000Z',
      expectedNumber: 4,
    };

    it('publishes through the writer as the user and tells every process', async () => {
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', body);
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ id: VERSION.id, number: 4, requiresRenewal: true });
      expect(mocks.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          key: 'terms_of_service',
          texts: { en: '<p>Terms</p>', de: '<p>AGB</p>' },
          requiresRenewal: true,
          changeNote: 'New fees',
          publishedByUserId: USER_ID,
          actor: expect.objectContaining({ actor: 'operator', actorUserId: USER_ID }),
          expected: { draftUpdatedAt: new Date('2026-12-05T08:00:00.000Z'), number: 4 },
        }),
      );
      expect(published).toEqual([
        { channel: 'cache_invalidate', message: JSON.stringify({ kind: 'legal_documents' }) },
      ]);
      expect(mocks.clearCache).toHaveBeenCalled();
    });

    it('stores the sanitized text: no form, password input, style or script reaches the writer (AF-M1)', async () => {
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', {
        ...body,
        texts: {
          en:
            '<p>Terms</p><div style="position:fixed;inset:0"><form action="https://evil.example" method="post">' +
            '<input type="password" name="pw"><button>Sign In</button></form></div><script>x()</script>',
          de: '<style>*{}</style><p onclick="x()">AGB</p>',
        },
      });
      expect(res.statusCode).toBe(201);
      const call = mocks.publish.mock.calls[0]?.[0] as { texts: Record<string, string> };
      expect(call.texts).toEqual({ en: '<p>Terms</p><div></div>', de: '<p>AGB</p>' });
      expect(JSON.stringify(call.texts)).not.toMatch(/form|input|button|style|script|onclick/);
    });

    it('refuses a version whose English text is only unsafe markup', async () => {
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', {
        ...body,
        texts: { en: '<script>alert(1)</script><form><input></form>' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ details: { problems: ['english_required'] } });
      expect(mocks.publish).not.toHaveBeenCalled();
    });

    it('answers 409 when the draft or the version changed since the editor loaded (LA-L1)', async () => {
      mocks.publish.mockRejectedValueOnce(
        new mocks.DraftChanged(new Date('2026-12-05T09:30:00.000Z')),
      );
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', body);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        code: 'LEGAL_DOCUMENT_DRAFT_CHANGED',
        draftUpdatedAt: '2026-12-05T09:30:00.000Z',
      });
      expect(published).toEqual([]);
    });

    it('refuses a publish without the loaded draft time and version number', async () => {
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', {
        texts: body.texts,
        requiresRenewal: true,
        changeNote: 'New fees',
      });
      expect(res.statusCode).toBe(400);
      expect(mocks.publish).not.toHaveBeenCalled();
    });

    it('refuses a version without an English text', async () => {
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', {
        ...body,
        texts: { de: '<p>AGB</p>', en: '   ' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { problems: ['english_required'] },
      });
      expect(mocks.publish).not.toHaveBeenCalled();
    });

    it('refuses template placeholders without the confirmation and names them per language', async () => {
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', {
        ...body,
        texts: { en: '<p>[Company Name] terms</p>', es: '<p>[Correo de Contacto]</p>' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: {
          problems: ['placeholders'],
          placeholders: [
            { language: 'en', placeholders: ['[Company Name]'] },
            { language: 'es', placeholders: ['[Correo de Contacto]'] },
          ],
        },
      });
      expect(mocks.publish).not.toHaveBeenCalled();
    });

    it('publishes template placeholders the admin confirmed', async () => {
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', {
        ...body,
        texts: { en: '<p>[Company Name] terms</p>' },
        confirmPlaceholders: true,
      });
      expect(res.statusCode).toBe(201);
      expect(mocks.publish).toHaveBeenCalledOnce();
    });

    it('refuses a change note of blanks and a missing one', async () => {
      const blank = await inject('POST', '/legal-documents/terms_of_service/versions', {
        ...body,
        changeNote: '   ',
      });
      expect(blank.statusCode).toBe(400);
      expect(blank.json().details.problems).toEqual(['change_note_required']);
      const missing = await inject('POST', '/legal-documents/terms_of_service/versions', {
        texts: body.texts,
        requiresRenewal: true,
        baseUpdatedAt: null,
        expectedNumber: 4,
      });
      expect(missing.statusCode).toBe(400);
      expect(mocks.publish).not.toHaveBeenCalled();
    });

    it('answers a site-restricted user 404 before any write', async () => {
      setMockUserSiteIds(['sit_a']);
      const res = await inject('POST', '/legal-documents/terms_of_service/versions', body);
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('NOT_FOUND');
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(published).toEqual([]);
    });

    it('answers 409 LEGAL_DOCUMENT_ARCHIVED and announces nothing for an archived document', async () => {
      mocks.publish.mockRejectedValueOnce(new mocks.Archived('archived'));
      const res = await inject('POST', '/legal-documents/charging-rules/versions', body);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_ARCHIVED' });
      expect(published).toEqual([]);
    });

    it('answers 404 LEGAL_DOCUMENT_NOT_FOUND for a key no document has', async () => {
      mocks.publish.mockRejectedValueOnce(new mocks.NotFound('missing'));
      const res = await inject('POST', '/legal-documents/cookie_policy/versions', body);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_NOT_FOUND' });
      expect(published).toEqual([]);
    });

    it('publishes a document an operator added by its key', async () => {
      const res = await inject('POST', '/legal-documents/charging-rules/versions', body);
      expect(res.statusCode).toBe(201);
      expect(mocks.publish).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'charging-rules' }),
      );
    });
  });

  describe('PUT /legal-documents/:key/draft', () => {
    it('passes the draft time the editor loaded and returns the new one', async () => {
      const res = await inject('PUT', '/legal-documents/privacy_policy/draft', {
        texts: { en: '<p>Draft</p>' },
        baseUpdatedAt: '2026-12-05T08:00:00.000Z',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ changed: true, draftUpdatedAt: '2026-12-05T10:00:00.000Z' });
      const call = mocks.saveDraft.mock.calls[0] as unknown[];
      expect(call[0]).toBe('privacy_policy');
      expect((call[2] as Date).toISOString()).toBe('2026-12-05T08:00:00.000Z');
      expect(call[3]).toBe(USER_ID);
    });

    it('saves the sanitized draft (AF-L1)', async () => {
      const res = await inject('PUT', '/legal-documents/privacy_policy/draft', {
        texts: {
          en: '<p>Draft</p><form action="https://evil.example"><input type="password"></form>',
        },
        baseUpdatedAt: null,
      });
      expect(res.statusCode).toBe(200);
      const call = mocks.saveDraft.mock.calls[0] as unknown[];
      expect(call[1]).toEqual({ en: '<p>Draft</p>' });
    });

    it('answers 409 LEGAL_DOCUMENT_DRAFT_CHANGED when another user saved in between', async () => {
      mocks.saveDraft.mockRejectedValue(
        new mocks.DraftChanged(new Date('2026-12-05T09:30:00.000Z')),
      );
      const res = await inject('PUT', '/legal-documents/privacy_policy/draft', {
        texts: { en: '<p>Mine</p>' },
        baseUpdatedAt: null,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        code: 'LEGAL_DOCUMENT_DRAFT_CHANGED',
        draftUpdatedAt: '2026-12-05T09:30:00.000Z',
      });
    });

    it('answers 409 LEGAL_DOCUMENT_ARCHIVED for an archived document', async () => {
      mocks.saveDraft.mockRejectedValue(new mocks.Archived('archived'));
      const res = await inject('PUT', '/legal-documents/charging-rules/draft', {
        texts: { en: '<p>Mine</p>' },
        baseUpdatedAt: null,
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_ARCHIVED' });
    });

    it('refuses a base time that is not a time', async () => {
      const res = await inject('PUT', '/legal-documents/privacy_policy/draft', {
        texts: { en: '<p>Mine</p>' },
        baseUpdatedAt: 'yesterday',
      });
      expect(res.statusCode).toBe(400);
      expect(mocks.saveDraft).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /legal-documents/:key', () => {
    it('announces a changed requirement to every process', async () => {
      mocks.update.mockResolvedValue({ changed: true });
      const res = await inject('PATCH', '/legal-documents/privacy_policy', {
        requirement: 'accept',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ changed: true, requirement: 'accept' });
      expect(published).toHaveLength(1);
    });

    it('announces nothing when the requirement stayed the same', async () => {
      mocks.update.mockResolvedValue({ changed: false });
      const res = await inject('PATCH', '/legal-documents/privacy_policy', {
        requirement: 'accept',
      });
      expect(res.statusCode).toBe(200);
      expect(published).toEqual([]);
    });

    it('refuses an unknown requirement', async () => {
      const res = await inject('PATCH', '/legal-documents/privacy_policy', { requirement: 'sign' });
      expect(res.statusCode).toBe(400);
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it('renames a document an operator added and announces it', async () => {
      const res = await inject('PATCH', '/legal-documents/charging-rules', {
        names: { en: 'House Rules', de: 'Hausordnung' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ changed: true });
      expect(mocks.update).toHaveBeenCalledWith(
        'charging-rules',
        { names: { en: 'House Rules', de: 'Hausordnung' } },
        expect.objectContaining({ actor: 'operator' }),
      );
      expect(published).toHaveLength(1);
    });

    it('sends names and requirement to one writer call, one transaction (review INFO-1)', async () => {
      const res = await inject('PATCH', '/legal-documents/charging-rules', {
        names: { en: 'House Rules' },
        requirement: 'accept',
      });
      expect(res.statusCode).toBe(200);
      expect(mocks.update).toHaveBeenCalledTimes(1);
      expect(mocks.update).toHaveBeenCalledWith(
        'charging-rules',
        { names: { en: 'House Rules' }, requirement: 'accept' },
        expect.objectContaining({ actor: 'operator' }),
      );
    });

    it('stores nothing and announces nothing when the writer refuses an archived document', async () => {
      mocks.update.mockRejectedValueOnce(new mocks.Archived('archived'));
      const res = await inject('PATCH', '/legal-documents/charging-rules', {
        names: { en: 'House Rules' },
        requirement: 'accept',
      });
      expect(res.statusCode).toBe(409);
      expect(mocks.update).toHaveBeenCalledTimes(1);
      expect(published).toEqual([]);
    });

    it('answers 400 LEGAL_DOCUMENT_SYSTEM for the names of a system document', async () => {
      mocks.update.mockRejectedValueOnce(new mocks.SystemDoc('system'));
      const res = await inject('PATCH', '/legal-documents/terms_of_service', {
        names: { en: 'Our Terms' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_SYSTEM' });
      expect(published).toEqual([]);
    });

    it('refuses a rename that removes the last name before any write', async () => {
      const res = await inject('PATCH', '/legal-documents/charging-rules', {
        names: { en: '', de: '  ' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { problems: ['name_required'] },
      });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it('renames to a name in one language other than English', async () => {
      const res = await inject('PATCH', '/legal-documents/charging-rules', {
        names: { de: 'Hausordnung' },
      });
      expect(res.statusCode).toBe(200);
      expect(mocks.update).toHaveBeenCalledWith(
        'charging-rules',
        expect.objectContaining({ names: { de: 'Hausordnung' } }),
        expect.anything(),
      );
    });

    it('answers 409 LEGAL_DOCUMENT_ARCHIVED for a requirement change of an archived document', async () => {
      mocks.update.mockRejectedValueOnce(new mocks.Archived('archived'));
      const res = await inject('PATCH', '/legal-documents/charging-rules', {
        requirement: 'accept',
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_ARCHIVED' });
      expect(published).toEqual([]);
    });

    it('answers 404 LEGAL_DOCUMENT_NOT_FOUND for a key no document has', async () => {
      const res = await inject('PATCH', '/legal-documents/cookie_policy', {
        requirement: 'accept',
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'LEGAL_DOCUMENT_NOT_FOUND' });
      expect(mocks.update).not.toHaveBeenCalled();
    });
  });

  describe('GET /legal-documents/:key/publish-impact', () => {
    it('counts the drivers a publish with renewal would ask', async () => {
      mocks.impact.mockResolvedValue({ activeDrivers: 12, driversAsked: 12, nextVersion: 5 });
      const res = await inject(
        'GET',
        '/legal-documents/terms_of_service/publish-impact?change=publish&requiresRenewal=true',
      );
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ activeDrivers: 12, driversAsked: 12, nextVersion: 5 });
      expect(mocks.impact).toHaveBeenCalledWith('terms_of_service', {
        kind: 'publish',
        requiresRenewal: true,
      });
    });

    it('passes a requirement change', async () => {
      mocks.impact.mockResolvedValue({ activeDrivers: 3, driversAsked: 2, nextVersion: 1 });
      await inject(
        'GET',
        '/legal-documents/privacy_policy/publish-impact?change=requirement&requirement=accept',
      );
      expect(mocks.impact).toHaveBeenCalledWith('privacy_policy', {
        kind: 'requirement',
        requirement: 'accept',
      });
    });

    it('passes bringing an archived document back', async () => {
      mocks.impact.mockResolvedValue({ activeDrivers: 3, driversAsked: 3, nextVersion: 2 });
      await inject('GET', '/legal-documents/charging-rules/publish-impact?change=unarchive');
      expect(mocks.impact).toHaveBeenCalledWith('charging-rules', { kind: 'unarchive' });
    });

    it('refuses a requirement change without the requirement', async () => {
      const res = await inject(
        'GET',
        '/legal-documents/privacy_policy/publish-impact?change=requirement',
      );
      expect(res.statusCode).toBe(400);
      expect(mocks.impact).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /legal-documents/:key/draft', () => {
    it('discards through the writer', async () => {
      mocks.discardDraft.mockResolvedValue({ changed: true });
      const res = await inject(
        'DELETE',
        '/legal-documents/terms_of_service/draft?baseUpdatedAt=2026-12-05T10:00:00.000Z',
      );
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ changed: true });
      expect(mocks.discardDraft).toHaveBeenCalledWith(
        'terms_of_service',
        new Date('2026-12-05T10:00:00.000Z'),
        expect.objectContaining({ actor: 'operator' }),
      );
    });

    it('answers 409 with the stored draft time when the draft is not the loaded one', async () => {
      const stored = new Date('2026-12-05T10:30:00.000Z');
      mocks.discardDraft.mockRejectedValue(new mocks.DraftChanged(stored));
      // A client that names no draft (an older one) loaded none.
      const res = await inject('DELETE', '/legal-documents/terms_of_service/draft');
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        code: 'LEGAL_DOCUMENT_DRAFT_CHANGED',
        draftUpdatedAt: stored.toISOString(),
      });
      expect(mocks.discardDraft).toHaveBeenCalledWith(
        'terms_of_service',
        null,
        expect.objectContaining({ actor: 'operator' }),
      );
    });
  });

  describe('GET /drivers/:id/legal-acceptances', () => {
    const PUBLISHED = new Date('2026-12-05T09:00:00.000Z');

    beforeEach(() => {
      mocks.currentVersions.mockResolvedValue(
        new Map([
          [
            'terms_of_service',
            {
              id: 'ldc_000000000001',
              key: 'terms_of_service',
              names: { en: 'Terms of Service' },
              system: true,
              requirement: 'accept',
              current: {
                id: 'ldv_t3',
                number: 3,
                texts: {},
                requiresRenewal: true,
                publishedAt: PUBLISHED,
                renewalFloor: 3,
              },
            },
          ],
          [
            'privacy_policy',
            {
              id: 'ldc_000000000002',
              key: 'privacy_policy',
              names: { en: 'Privacy Policy' },
              system: true,
              requirement: 'acknowledge',
              current: null,
            },
          ],
        ]),
      );
      mocks.driverAcceptances.mockResolvedValue([
        {
          id: 7,
          documentKey: 'terms_of_service',
          documentNames: { en: 'Terms of Service' },
          documentArchived: false,
          versionId: 'ldv_t2',
          versionNumber: 2,
          kind: 'accepted',
          channel: 'portal',
          ipAddress: '203.0.113.7',
          userAgent: 'Mozilla/5.0',
          acceptedAt: PUBLISHED,
          counts: true,
        },
      ]);
    });

    it("shows each document's status and the driver's history, owing a renewed version", async () => {
      mocks.selectRows = [{ id: 'drv_1' }];
      const res = await inject('GET', '/drivers/drv_1/legal-acceptances');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        documents: [
          {
            key: 'terms_of_service',
            names: { en: 'Terms of Service' },
            requirement: 'accept',
            currentVersion: { id: 'ldv_t3', number: 3, publishedAt: PUBLISHED.toISOString() },
            accepted: { versionNumber: 2, kind: 'accepted', acceptedAt: PUBLISHED.toISOString() },
            owed: true,
          },
          {
            key: 'privacy_policy',
            names: { en: 'Privacy Policy' },
            requirement: 'acknowledge',
            currentVersion: null,
            accepted: null,
            owed: false,
          },
        ],
        history: [
          {
            id: 7,
            documentKey: 'terms_of_service',
            documentNames: { en: 'Terms of Service' },
            documentArchived: false,
            versionId: 'ldv_t2',
            versionNumber: 2,
            kind: 'accepted',
            channel: 'portal',
            ipAddress: '203.0.113.7',
            userAgent: 'Mozilla/5.0',
            acceptedAt: PUBLISHED.toISOString(),
          },
        ],
      });
    });

    it('answers 404 DRIVER_NOT_FOUND for an unknown driver', async () => {
      const res = await inject('GET', '/drivers/drv_missing/legal-acceptances');
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'DRIVER_NOT_FOUND' });
    });

    it('answers a site-restricted user like the driver page (OD-9)', async () => {
      setMockUserSiteIds(['sit_1']);
      mocks.selectRows = [{ id: 'drv_1' }];
      const res = await inject('GET', '/drivers/drv_1/legal-acceptances');
      expect(res.statusCode).toBe(200);
      expect(mocks.driverAcceptances).toHaveBeenCalledWith('drv_1');
      // The IP address and user agent are evidence for users with access to every site only.
      expect(res.json().history[0]).toMatchObject({
        id: 7,
        channel: 'portal',
        ipAddress: null,
        userAgent: null,
      });
    });
  });
});
