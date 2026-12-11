// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const DRIVER_ID = 'drv_000000000001';
const PUBLISHED = new Date('2026-12-05T09:00:00.000Z');

const { mocks } = vi.hoisted(() => {
  class Stale extends Error {
    constructor(readonly current: { id: string; number: number } | null) {
      super('stale');
    }
  }
  return {
    mocks: {
      Stale,
      current: vi.fn(),
      history: vi.fn(),
      owed: vi.fn(),
      accept: vi.fn(),
      NotFound: class extends Error {},
    },
  };
});

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCurrentLegalVersions: mocks.current,
  listDriverLegalAcceptances: mocks.history,
  owedLegalDocumentsForDriver: mocks.owed,
  acceptLegalDocumentVersion: mocks.accept,
  LegalDocumentVersionStaleError: mocks.Stale,
  LegalDocumentNotFoundError: mocks.NotFound,
}));

import { registerAuth } from '../plugins/auth.js';
import { portalLegalRoutes } from '../routes/portal/legal.js';

const TERMS_OWED = {
  key: 'terms_of_service',
  versionId: 'ldv_t2',
  versionNumber: 2,
  requirement: 'accept',
};

// The owed document as the API sends it: its key again as type, for older clients.
const TERMS_OWED_SENT = { ...TERMS_OWED, type: 'terms_of_service' };

// The active documents in their order: the system documents and one an operator added.
function versions() {
  return new Map([
    [
      'terms_of_service',
      {
        id: 'ldc_000000000001',
        key: 'terms_of_service',
        names: { en: 'Terms of Service', de: 'Nutzungsbedingungen' },
        system: true,
        requirement: 'accept',
        current: {
          id: 'ldv_t2',
          number: 2,
          texts: { en: '<p>Terms</p>', de: '<p>AGB</p>' },
          requiresRenewal: true,
          publishedAt: PUBLISHED,
          renewalFloor: 2,
        },
      },
    ],
    [
      'charging-rules',
      {
        id: 'ldc_rules',
        key: 'charging-rules',
        names: { en: 'Charging Rules' },
        system: false,
        requirement: 'acknowledge',
        current: {
          id: 'ldv_r1',
          number: 1,
          texts: { en: '<p>Rules</p>' },
          requiresRenewal: false,
          publishedAt: PUBLISHED,
          renewalFloor: 1,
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
        requirement: 'none',
        current: null,
      },
    ],
  ]);
}

describe('portal legal routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    await app.register(portalLegalRoutes);
    await app.ready();
    token = app.jwt.sign({ driverId: DRIVER_ID, type: 'driver' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mocks.current.mockResolvedValue(versions());
    mocks.history.mockResolvedValue([]);
    mocks.owed.mockResolvedValue([TERMS_OWED]);
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  describe('GET /portal/legal/current', () => {
    it('lists the current versions and what a newcomer owes, without a session', async () => {
      const res = await app.inject({ method: 'GET', url: '/portal/legal/current' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        documents: [
          {
            key: 'terms_of_service',
            type: 'terms_of_service',
            name: 'Terms of Service',
            system: true,
            requirement: 'accept',
            current: { id: 'ldv_t2', number: 2, publishedAt: PUBLISHED.toISOString() },
          },
          {
            key: 'charging-rules',
            type: 'charging-rules',
            name: 'Charging Rules',
            system: false,
            requirement: 'acknowledge',
            current: { id: 'ldv_r1', number: 1, publishedAt: PUBLISHED.toISOString() },
          },
          {
            key: 'privacy_policy',
            type: 'privacy_policy',
            name: 'Privacy Policy',
            system: true,
            requirement: 'none',
            current: null,
          },
        ],
        owed: [
          TERMS_OWED_SENT,
          {
            key: 'charging-rules',
            type: 'charging-rules',
            versionId: 'ldv_r1',
            versionNumber: 1,
            requirement: 'acknowledge',
          },
        ],
      });
      const de = await app.inject({ method: 'GET', url: '/portal/legal/current?lang=de' });
      expect(de.json().documents.map((d: { name: string }) => d.name)).toEqual([
        'Nutzungsbedingungen',
        'Charging Rules',
        'Privacy Policy',
      ]);
    });

    it('names a document without an English name by its first name, else by its key', async () => {
      const docs: Map<string, Record<string, unknown>> = versions();
      const rules = docs.get('charging-rules');
      if (rules == null) throw new Error('fixture');
      docs.set('charging-rules', { ...rules, names: { zh: '充电规则', 'zh-TW': '充電規則' } });
      docs.set('privacy_policy', { ...(docs.get('privacy_policy') ?? rules), names: {} });
      mocks.current.mockResolvedValue(docs);
      const en = await app.inject({ method: 'GET', url: '/portal/legal/current?lang=en' });
      expect(en.json().documents.map((d: { name: string }) => d.name)).toEqual([
        'Terms of Service',
        '充电规则',
        'privacy_policy',
      ]);
      const tw = await app.inject({ method: 'GET', url: '/portal/legal/current?lang=zh-TW' });
      expect(tw.json().documents[1].name).toBe('充電規則');
    });

    it('answers 503 when the documents cannot be read', async () => {
      mocks.current.mockRejectedValue(new Error('down'));
      const res = await app.inject({ method: 'GET', url: '/portal/legal/current' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ code: 'LEGAL_ACCEPTANCE_UNAVAILABLE' });
    });
  });

  describe('GET /portal/legal', () => {
    // AUTH-L1, case 713: answers given before the address was taken back by a reset.
    it('shows no answer from an earlier round of answers', async () => {
      mocks.history.mockResolvedValue([
        {
          id: 1,
          documentKey: 'terms_of_service',
          versionId: 'ldv_t1',
          versionNumber: 1,
          kind: 'accepted',
          channel: 'portal',
          ipAddress: null,
          userAgent: null,
          acceptedAt: PUBLISHED,
          counts: false,
        },
      ]);
      const res = await app.inject({ method: 'GET', url: '/portal/legal', headers: auth() });
      expect(res.statusCode).toBe(200);
      expect(res.json().documents[0]).toMatchObject({ key: 'terms_of_service', acceptance: null });
    });

    it("returns each document's text in the language, else English, with the driver's answer", async () => {
      mocks.history.mockResolvedValue([
        {
          id: 1,
          documentKey: 'terms_of_service',
          versionId: 'ldv_t1',
          versionNumber: 1,
          kind: 'accepted',
          channel: 'portal',
          ipAddress: null,
          userAgent: null,
          acceptedAt: PUBLISHED,
          counts: true,
        },
      ]);
      const de = await app.inject({ method: 'GET', url: '/portal/legal?lang=de', headers: auth() });
      expect(de.statusCode).toBe(200);
      const body = de.json();
      expect(body.documents[0]).toMatchObject({
        key: 'terms_of_service',
        name: 'Nutzungsbedingungen',
        owed: true,
        current: { id: 'ldv_t2', number: 2, html: '<p>AGB</p>' },
        acceptance: { versionId: 'ldv_t1', versionNumber: 1, kind: 'accepted' },
      });
      expect(body.documents[1]).toMatchObject({
        key: 'charging-rules',
        current: { id: 'ldv_r1', html: '<p>Rules</p>' },
        acceptance: null,
        owed: false,
      });
      expect(body.documents[2]).toMatchObject({
        key: 'privacy_policy',
        current: null,
        owed: false,
      });
      expect(body.owed).toEqual([TERMS_OWED_SENT]);

      const zh = await app.inject({ method: 'GET', url: '/portal/legal?lang=zh', headers: auth() });
      expect(zh.json().documents[0]?.current.html).toBe('<p>Terms</p>');
    });

    it('needs a driver session', async () => {
      const res = await app.inject({ method: 'GET', url: '/portal/legal' });
      expect(res.statusCode).toBe(401);
    });

    it('answers 503 when the answers cannot be read', async () => {
      mocks.history.mockRejectedValue(new Error('down'));
      const res = await app.inject({ method: 'GET', url: '/portal/legal', headers: auth() });
      expect(res.statusCode).toBe(503);
    });
  });

  describe('POST /portal/legal/accept', () => {
    it('records the answer with the request evidence and returns what is still owed', async () => {
      mocks.accept.mockResolvedValue({ recorded: true, versionNumber: 2, kind: 'accepted' });
      mocks.owed.mockResolvedValue([]);
      const res = await app.inject({
        method: 'POST',
        url: '/portal/legal/accept',
        headers: { ...auth(), 'user-agent': 'UA/1' },
        payload: { documentKey: 'terms_of_service', versionId: 'ldv_t2' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        documentKey: 'terms_of_service',
        documentType: 'terms_of_service',
        versionId: 'ldv_t2',
        versionNumber: 2,
        kind: 'accepted',
        recorded: true,
        owed: [],
      });
      expect(mocks.accept).toHaveBeenCalledWith({
        driverId: DRIVER_ID,
        documentKey: 'terms_of_service',
        versionId: 'ldv_t2',
        evidence: { channel: 'portal', ipAddress: '127.0.0.1', userAgent: 'UA/1' },
        actor: { actor: 'driver', actorDriverId: DRIVER_ID },
        // The token's session version: an answer from an ended session is refused (case 713).
        sessionVersion: 0,
      });
    });

    it('records an answer from the mobile app as channel app', async () => {
      mocks.accept.mockResolvedValue({ recorded: false, versionNumber: 2, kind: 'accepted' });
      await app.inject({
        method: 'POST',
        url: '/portal/legal/accept',
        headers: { ...auth(), 'x-client': 'mobile' },
        payload: { documentKey: 'terms_of_service', versionId: 'ldv_t2' },
      });
      expect(mocks.accept).toHaveBeenCalledWith(
        expect.objectContaining({
          evidence: expect.objectContaining({ channel: 'app' }) as unknown,
        }),
      );
    });

    it('answers 409 LEGAL_DOCUMENT_VERSION_STALE with the current version', async () => {
      mocks.accept.mockRejectedValue(new mocks.Stale({ id: 'ldv_t3', number: 3 }));
      const res = await app.inject({
        method: 'POST',
        url: '/portal/legal/accept',
        headers: auth(),
        payload: { documentType: 'terms_of_service', versionId: 'ldv_t2' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({
        error: 'A newer version of the document was published. Read it and answer again.',
        code: 'LEGAL_DOCUMENT_VERSION_STALE',
        details: { currentVersion: { id: 'ldv_t3', number: 3 } },
      });
    });

    it('takes the documentType of a client written before custom documents as the key', async () => {
      mocks.accept.mockResolvedValue({ recorded: true, versionNumber: 2, kind: 'accepted' });
      const res = await app.inject({
        method: 'POST',
        url: '/portal/legal/accept',
        headers: auth(),
        payload: { documentType: 'terms_of_service', versionId: 'ldv_t2' },
      });
      expect(res.statusCode).toBe(200);
      expect(mocks.accept).toHaveBeenCalledWith(
        expect.objectContaining({ documentKey: 'terms_of_service' }),
      );
    });

    it('refuses an answer that names no document', async () => {
      mocks.accept.mockClear();
      const res = await app.inject({
        method: 'POST',
        url: '/portal/legal/accept',
        headers: auth(),
        payload: { versionId: 'ldv_t2' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(mocks.accept).not.toHaveBeenCalled();
    });

    it('answers 404 LEGAL_DOCUMENT_NOT_FOUND for an archived or unknown document (L6)', async () => {
      mocks.accept.mockRejectedValue(new mocks.NotFound('gone'));
      const res = await app.inject({
        method: 'POST',
        url: '/portal/legal/accept',
        headers: auth(),
        payload: { documentKey: 'charging-rules', versionId: 'ldv_r1' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        error: 'Legal document not found',
        code: 'LEGAL_DOCUMENT_NOT_FOUND',
      });
    });
  });
});
