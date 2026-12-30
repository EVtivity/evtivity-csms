// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { count, desc, eq, inArray } from 'drizzle-orm';
import {
  db,
  discardLegalDocumentDraft,
  getCurrentLegalVersions,
  getLegalDocument,
  getLegalDocumentVersion,
  LegalDocumentDraftChangedError,
  legalDocumentVersions,
  legalPublishImpact,
  legalVersionAcceptanceCounts,
  listDriverLegalAcceptances,
  drivers,
  publishLegalDocumentVersion,
  saveLegalDocumentDraft,
  users,
  listLegalDocuments,
  updateLegalDocument,
  LegalDocumentArchivedError,
  LegalDocumentNamesError,
  LegalDocumentNotFoundError,
  LegalDocumentSystemError,
} from '@evtivity/database';
import { UI_LANGUAGES } from '@evtivity/lib/languages';
import {
  LEGAL_CHANGE_NOTE_MAX_LENGTH,
  LEGAL_REQUIREMENTS,
  LEGAL_TEXT_MAX_LENGTH,
  legalNamesProblems,
  legalTextsProblems,
  type LegalRequirement,
  type LegalTexts,
} from '@evtivity/lib/legal-documents';
import { legalTextsPlaceholders } from '@evtivity/lib/legal-placeholders';
import { sanitizeLegalTexts } from '@evtivity/lib/legal-html';
import { owedLegalDocuments } from '@evtivity/lib/legal-acceptance';
import { legalTemplateFor } from '@evtivity/lib/legal-default-content';
import {
  allSites,
  announceLegalDocumentsChange,
  DOCUMENT_ARCHIVED,
  DOCUMENT_NOT_FOUND,
  iso,
  keyParams,
  namesInput,
  namesItem,
  namesSchema,
} from '../lib/legal-document-route-helpers.js';
import { zodSchema } from '../lib/zod-schema.js';
import { paginationQuery } from '../lib/pagination.js';
import {
  badRequestWith,
  errorResponse,
  errorWith,
  itemResponse,
  paginatedResponse,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { isAllSiteUser } from '../lib/site-access.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { authorize } from '../middleware/rbac.js';

const versionParams = keyParams.extend({
  number: z.coerce
    .number()
    .int()
    .min(1)
    .describe('Version number, 1 for the first published version'),
});

const textsSchema = z
  .object(
    Object.fromEntries(
      UI_LANGUAGES.map((lang) => [
        lang,
        z
          .string()
          .max(LEGAL_TEXT_MAX_LENGTH)
          .optional()
          .describe(`HTML text in ${lang}; leave out or empty for none`),
      ]),
    ),
  )
  .describe(
    'HTML text per portal language (en, de, es, zh, zh-TW); English is required to publish',
  );

const draftBody = z.object({
  texts: textsSchema,
  baseUpdatedAt: z.iso
    .datetime()
    .nullable()
    .describe(
      'The draftUpdatedAt the editor loaded (null when it started without a draft); another value answers 409 LEGAL_DOCUMENT_DRAFT_CHANGED',
    ),
});

const impactQuery = z.object({
  change: z
    .enum(['publish', 'requirement', 'unarchive'])
    .describe(
      'publish: the next version; requirement: a requirement change; unarchive: bringing an archived document back',
    ),
  requiresRenewal: z
    .boolean()
    .optional()
    .describe('For change=publish: whether the next version requires renewal'),
  requirement: z
    .enum(LEGAL_REQUIREMENTS)
    .optional()
    .describe('For change=requirement: the requirement to set'),
});

const publishBody = z.object({
  texts: textsSchema,
  baseUpdatedAt: z.iso
    .datetime()
    .nullable()
    .describe(
      'The draftUpdatedAt the editor loaded (null when it started without a draft); another stored draft time answers 409 LEGAL_DOCUMENT_DRAFT_CHANGED',
    ),
  expectedNumber: z
    .number()
    .int()
    .min(1)
    .describe(
      'The version number the publish dialog showed (the current number plus 1); another next number (a version published since) answers 409 LEGAL_DOCUMENT_DRAFT_CHANGED',
    ),
  requiresRenewal: z
    .boolean()
    .describe(
      'True: drivers must accept or acknowledge this version again. False: a minor change (a typo fix) that keeps earlier acceptances',
    ),
  changeNote: z
    .string()
    .min(1)
    .max(LEGAL_CHANGE_NOTE_MAX_LENGTH)
    .describe('What changed, shown in the version history (required)'),
  confirmPlaceholders: z
    .boolean()
    .optional()
    .describe(
      'True: publish although a text still holds a placeholder of the built-in template (such as [Company Name]). Without it such a publish answers 400 VALIDATION_ERROR with problems placeholders and details.placeholders',
    ),
});

const updateBody = z.object({
  requirement: z
    .enum(LEGAL_REQUIREMENTS)
    .optional()
    .describe(
      'What drivers do with the document: none (Show Only), acknowledge (confirm they have read it) or accept (agree to it)',
    ),
  names: namesSchema
    .optional()
    .describe(
      'New names of a document an operator added; the Terms of Service and the Privacy Policy keep theirs (400 LEGAL_DOCUMENT_SYSTEM)',
    ),
  base: z
    .object({ names: namesSchema.describe('The names the caller loaded') })
    .optional()
    .describe(
      'What the caller loaded. With it only the names that differ from it change, so a language somebody else named meanwhile stays. Left out, `names` replaces all of them',
    ),
});

const textsItem = z
  .record(z.string(), z.string())
  .describe('HTML text per portal language (en, de, es, zh, zh-TW)');

const versionSummary = z
  .object({
    id: z.string().describe('Version ID (ldv_...)'),
    number: z.number().int().describe('Version number'),
    requiresRenewal: z
      .boolean()
      .describe('Whether drivers had to accept or acknowledge this version again'),
    changeNote: z.string().nullable().describe('What changed'),
    publishedAt: z.string().describe('When the version was published'),
    publishedByUserId: z
      .string()
      .nullable()
      .describe('The user who published it; null when the system did (migration, demo seed)'),
    publishedByName: z.string().nullable().describe('Name of that user, when known'),
    acceptedDrivers: z
      .number()
      .int()
      .optional()
      .describe('In the version list: how many drivers accepted or acknowledged this version'),
  })
  .loose();

const versionDetail = versionSummary.extend({ texts: textsItem }).loose();

const documentSummary = z
  .object({
    id: z.string().describe('Document ID (ldc_...)'),
    key: z.string().describe('The stable key of the document; it never changes'),
    type: z.string().describe('The same as key, for clients written before custom documents'),
    names: namesItem,
    system: z.boolean().describe('Terms of Service or Privacy Policy: never archived, names fixed'),
    sortOrder: z.number().int().describe('Place in the order drivers see, 0 first'),
    archivedAt: z
      .string()
      .nullable()
      .describe('When the document was archived; null while it is active'),
    requirement: z.enum(LEGAL_REQUIREMENTS).describe('What drivers do with the document'),
    currentVersion: z
      .number()
      .int()
      .nullable()
      .describe('Number of the current version; null while none is published'),
    currentPublishedAt: z
      .string()
      .nullable()
      .describe('When the current version was published; null while none is published'),
    hasDraft: z.boolean().describe('Whether an unpublished draft is stored'),
  })
  .loose();

const documentDetail = documentSummary
  .extend({
    draft: textsItem.nullable().describe('The stored draft, or null'),
    draftUpdatedAt: z.string().nullable().describe('When the draft was last saved'),
    current: versionDetail.nullable().describe('The current version with its texts, or null'),
    template: textsItem
      .nullable()
      .describe(
        'The built-in template of a system document, the starting text while nothing is published; null for a document an operator added',
      ),
  })
  .loose();

const changedItem = z
  .object({ changed: z.boolean().describe('False when the request changed nothing') })
  .loose();

const draftSaved = changedItem
  .extend({
    draftUpdatedAt: z
      .string()
      .nullable()
      .describe('When the stored draft was saved; send it as baseUpdatedAt with the next save'),
  })
  .loose();

const impactItem = z
  .object({
    activeDrivers: z.number().int().describe('Drivers that are active and not erased'),
    driversAsked: z
      .number()
      .int()
      .describe(
        'Of them, the drivers who would have to accept or acknowledge the document at their next sign-in or app start',
      ),
    nextVersion: z.number().int().describe('The number the next published version gets'),
  })
  .loose();

const updateItem = changedItem
  .extend({ requirement: z.enum(LEGAL_REQUIREMENTS).describe('The requirement now stored') })
  .loose();

const notFound = errorWith('Legal document or version not found', [
  ERROR_CODES.NOT_FOUND,
  ERROR_CODES.LEGAL_DOCUMENT_NOT_FOUND,
]);
const draftConflict = {
  ...errorResponse,
  description:
    'Another user saved, discarded or published the draft since it was loaded (LEGAL_DOCUMENT_DRAFT_CHANGED), or the document is archived (LEGAL_DOCUMENT_ARCHIVED)',
};
const discardQuery = z.object({
  baseUpdatedAt: z.iso
    .datetime()
    .optional()
    .describe('The draftUpdatedAt of the draft to discard; left out: no draft was loaded'),
});
const archivedConflict = {
  ...errorResponse,
  description:
    'The document is archived: bring it back before changing it (LEGAL_DOCUMENT_ARCHIVED)',
};
const publishBadRequest = badRequestWith(
  'The texts cannot be published',
  [ERROR_CODES.VALIDATION_ERROR],
  {
    details: z
      .object({
        problems: z
          .array(z.string())
          .describe(
            'english_required, change_note_required, too_long:<language> for a text over the limit, or placeholders for template placeholders sent without confirmPlaceholders',
          ),
        placeholders: z
          .array(
            z
              .object({
                language: z.enum(UI_LANGUAGES).describe('The language of the text'),
                placeholders: z
                  .array(z.string())
                  .describe('The template placeholders that text still holds'),
              })
              .loose(),
          )
          .optional()
          .describe('With problems placeholders: the placeholders per language'),
      })
      .loose()
      .describe('Why the texts were refused'),
  },
);

const driverParams = z.object({ id: z.string().min(1).max(64).describe('Driver ID') });

const DRIVER_NOT_FOUND = { error: 'Driver not found', code: 'DRIVER_NOT_FOUND' } as const;

const driverLegalItem = z
  .object({
    documents: z
      .array(
        z
          .object({
            key: z.string().describe('The key of the document'),
            names: namesItem,
            requirement: z.enum(LEGAL_REQUIREMENTS).describe('What drivers do with the document'),
            currentVersion: z
              .object({
                id: z.string().describe('Version ID'),
                number: z.number().int().describe('Version number'),
                publishedAt: z.string().describe('When it was published'),
              })
              .loose()
              .nullable()
              .describe('The current version; null while none is published'),
            accepted: z
              .object({
                versionNumber: z.number().int().describe('The version the driver answered last'),
                kind: z.enum(['accepted', 'acknowledged']).describe('What the driver did'),
                acceptedAt: z.string().describe('When'),
              })
              .loose()
              .nullable()
              .describe("The driver's newest answer; null when never answered"),
            owed: z
              .boolean()
              .describe('The driver must answer the current version at the next sign-in'),
          })
          .loose(),
      )
      .describe('The active documents in their order'),
    history: z
      .array(
        z
          .object({
            id: z.number().int().describe('Record ID'),
            documentKey: z.string().describe('The key of the document answered'),
            documentNames: namesItem,
            documentArchived: z
              .boolean()
              .describe('The document is archived: no longer shown or owed, its records kept'),
            versionId: z.string().describe('Version ID'),
            versionNumber: z.number().int().describe('Version number'),
            kind: z.enum(['accepted', 'acknowledged']).describe('What the driver did'),
            channel: z
              .enum(['registration', 'portal', 'app'])
              .describe('Where the driver answered'),
            ipAddress: z
              .string()
              .nullable()
              .describe('Client IP address; null after erasure and for site-restricted users'),
            userAgent: z
              .string()
              .nullable()
              .describe('Client user agent; null after erasure and for site-restricted users'),
            acceptedAt: z.string().describe('When'),
          })
          .loose(),
      )
      .describe('Every answer of the driver, newest first'),
  })
  .loose();

async function publisherNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id != null))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      email: users.email,
    })
    .from(users)
    .where(inArray(users.id, wanted));
  const names = new Map<string, string>();
  for (const row of rows) {
    const name = [row.firstName, row.lastName]
      .filter((part) => part != null && part !== '')
      .join(' ');
    names.set(row.id, name !== '' ? name : row.email);
  }
  return names;
}

function versionView(
  row: {
    id: string;
    number: number;
    requiresRenewal: boolean;
    changeNote: string | null;
    publishedAt: Date | string;
    publishedByUserId: string | null;
  },
  names: Map<string, string>,
) {
  return {
    id: row.id,
    number: row.number,
    requiresRenewal: row.requiresRenewal,
    changeNote: row.changeNote,
    publishedAt: iso(row.publishedAt) ?? '',
    publishedByUserId: row.publishedByUserId,
    publishedByName:
      row.publishedByUserId == null ? null : (names.get(row.publishedByUserId) ?? null),
  };
}

function textsInput(texts: Record<string, string | undefined>): LegalTexts {
  const out: LegalTexts = {};
  for (const lang of UI_LANGUAGES) {
    const text = texts[lang];
    if (typeof text === 'string') out[lang] = text;
  }
  return sanitizeLegalTexts(out);
}

export function legalDocumentRoutes(app: FastifyInstance): void {
  app.get(
    '/legal-documents',
    {
      onRequest: [authorize('legalDocuments:read')],
      schema: {
        tags: ['Settings'],
        summary: 'List the legal documents',
        description:
          'Every legal document: the active ones in the order drivers see them (the Terms of Service, the Privacy Policy and the documents operators added), then the archived ones, with their key, names, requirement, current version and draft state. Needs access to every site.',
        operationId: 'listLegalDocuments',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(z.object({ data: z.array(documentSummary) }).loose()),
          404: notFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const rows = await listLegalDocuments();
      return {
        data: rows.map((row) => ({
          id: row.id,
          key: row.key,
          type: row.key,
          names: row.names,
          system: row.system,
          sortOrder: row.sortOrder,
          archivedAt: iso(row.archivedAt),
          requirement: row.requirement,
          currentVersion: row.currentVersion,
          currentPublishedAt: iso(row.currentPublishedAt),
          hasDraft: row.hasDraft,
        })),
      };
    },
  );

  app.get(
    '/legal-documents/:key',
    {
      onRequest: [authorize('legalDocuments:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Get a legal document',
        description:
          'The key, names, requirement, the stored draft, the current version with its texts and, for the two system documents, the built-in template. Archived documents too. Needs access to every site.',
        operationId: 'getLegalDocument',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        response: { 200: itemResponse(documentDetail), 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      const doc = await getLegalDocument(key);
      if (doc == null) {
        await reply.status(404).send(DOCUMENT_NOT_FOUND);
        return;
      }
      const [latest] = await db
        .select({ number: legalDocumentVersions.number })
        .from(legalDocumentVersions)
        .where(eq(legalDocumentVersions.documentId, doc.id))
        .orderBy(desc(legalDocumentVersions.number))
        .limit(1);
      const current = latest == null ? null : await getLegalDocumentVersion(key, latest.number);
      const names = await publisherNames([current?.publishedByUserId ?? null]);
      return {
        id: doc.id,
        key: doc.key,
        type: doc.key,
        names: doc.nameTexts,
        system: doc.system,
        sortOrder: doc.sortOrder,
        archivedAt: iso(doc.archivedAt),
        requirement: doc.requirement as LegalRequirement,
        currentVersion: current?.number ?? null,
        currentPublishedAt: iso(current?.publishedAt ?? null),
        hasDraft: doc.draft != null,
        draft: doc.draft,
        draftUpdatedAt: iso(doc.draftUpdatedAt),
        current: current == null ? null : { ...versionView(current, names), texts: current.texts },
        template: legalTemplateFor(doc.key),
      };
    },
  );

  app.get(
    '/legal-documents/:key/versions',
    {
      onRequest: [authorize('legalDocuments:read')],
      schema: {
        tags: ['Settings'],
        summary: 'List the versions of a legal document',
        description:
          'Every published version, newest first, without the texts, with how many drivers accepted or acknowledged each. Needs access to every site.',
        operationId: 'listLegalDocumentVersions',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        querystring: zodSchema(paginationQuery.omit({ search: true })),
        response: { 200: paginatedResponse(versionSummary), 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      const { page, limit } = request.query as { page: number; limit: number };
      const doc = await getLegalDocument(key);
      if (doc == null) {
        await reply.status(404).send(DOCUMENT_NOT_FOUND);
        return;
      }
      const where = eq(legalDocumentVersions.documentId, doc.id);
      const [rows, totals] = await Promise.all([
        db
          .select({
            id: legalDocumentVersions.id,
            number: legalDocumentVersions.number,
            requiresRenewal: legalDocumentVersions.requiresRenewal,
            changeNote: legalDocumentVersions.changeNote,
            publishedAt: legalDocumentVersions.publishedAt,
            publishedByUserId: legalDocumentVersions.publishedByUserId,
          })
          .from(legalDocumentVersions)
          .where(where)
          .orderBy(desc(legalDocumentVersions.number))
          .limit(limit)
          .offset((page - 1) * limit),
        db.select({ n: count() }).from(legalDocumentVersions).where(where),
      ]);
      const [names, accepted] = await Promise.all([
        publisherNames(rows.map((r) => r.publishedByUserId)),
        legalVersionAcceptanceCounts(doc.id),
      ]);
      return {
        data: rows.map((r) => ({
          ...versionView(r, names),
          acceptedDrivers: accepted.get(r.id) ?? 0,
        })),
        total: totals[0]?.n ?? 0,
      };
    },
  );

  app.get(
    '/legal-documents/:key/versions/:number',
    {
      onRequest: [authorize('legalDocuments:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Get a version of a legal document',
        description: 'One published version with its texts. Needs access to every site.',
        operationId: 'getLegalDocumentVersion',
        security: [{ bearerAuth: [] }],
        params: zodSchema(versionParams),
        response: { 200: itemResponse(versionDetail), 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key, number } = request.params as z.infer<typeof versionParams>;
      const version = await getLegalDocumentVersion(key, number);
      if (version == null) {
        if ((await getLegalDocument(key)) == null) {
          await reply.status(404).send(DOCUMENT_NOT_FOUND);
          return;
        }
        await reply
          .status(404)
          .send({ error: 'Legal document version not found', code: 'NOT_FOUND' });
        return;
      }
      const names = await publisherNames([version.publishedByUserId]);
      return { ...versionView(version, names), texts: version.texts };
    },
  );

  app.get(
    '/legal-documents/:key/publish-impact',
    {
      onRequest: [authorize('legalDocuments:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Count the drivers a legal document change would ask',
        description:
          'How many active drivers would have to accept or acknowledge the document after publishing the next version, changing its requirement or bringing it back from the archive, decided by the same rule the acceptance check uses. Needs access to every site.',
        operationId: 'getLegalDocumentPublishImpact',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        querystring: zodSchema(impactQuery),
        response: {
          200: itemResponse(impactItem),
          400: errorWith('change=requirement without a requirement', [
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: notFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      const query = request.query as z.infer<typeof impactQuery>;
      if (query.change === 'requirement' && query.requirement == null) {
        await reply
          .status(400)
          .send({ error: 'change=requirement needs requirement', code: 'VALIDATION_ERROR' });
        return;
      }
      const impact = await legalPublishImpact(
        key,
        query.change === 'publish'
          ? { kind: 'publish', requiresRenewal: query.requiresRenewal ?? false }
          : query.change === 'unarchive'
            ? { kind: 'unarchive' }
            : { kind: 'requirement', requirement: query.requirement ?? 'none' },
      );
      if (impact == null) {
        await reply.status(404).send(DOCUMENT_NOT_FOUND);
        return;
      }
      return impact;
    },
  );

  app.put(
    '/legal-documents/:key/draft',
    {
      onRequest: [authorize('legalDocuments:write')],
      bodyLimit: 2 * 1024 * 1024,
      schema: {
        tags: ['Settings'],
        summary: 'Save the draft of a legal document',
        description:
          'Stores unpublished texts; drivers keep seeing the current version until a version is published. Needs access to every site.',
        operationId: 'saveLegalDocumentDraft',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        body: zodSchema(draftBody),
        response: { 200: itemResponse(draftSaved), 404: notFound, 409: draftConflict },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      const { texts, baseUpdatedAt } = request.body as z.infer<typeof draftBody>;
      const base = baseUpdatedAt == null ? null : new Date(baseUpdatedAt);
      const { userId } = request.user as { userId: string };
      try {
        const saved = await saveLegalDocumentDraft(
          key,
          textsInput(texts),
          base,
          userId,
          getAuditActor(request),
        );
        return { changed: saved.changed, draftUpdatedAt: iso(saved.draftUpdatedAt) };
      } catch (err) {
        if (err instanceof LegalDocumentNotFoundError) {
          await reply.status(404).send(DOCUMENT_NOT_FOUND);
          return;
        }
        if (err instanceof LegalDocumentArchivedError) {
          await reply.status(409).send(DOCUMENT_ARCHIVED);
          return;
        }
        if (!(err instanceof LegalDocumentDraftChangedError)) throw err;
        await reply.status(409).send({
          error: 'The draft changed since it was loaded: reload it before saving',
          code: 'LEGAL_DOCUMENT_DRAFT_CHANGED',
          draftUpdatedAt: iso(err.draftUpdatedAt),
        });
        return;
      }
    },
  );

  app.delete(
    '/legal-documents/:key/draft',
    {
      onRequest: [authorize('legalDocuments:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Discard the draft of a legal document',
        description:
          'Removes the stored draft. baseUpdatedAt names the draft the caller loaded: any other stored draft, also when it is left out, answers 409 LEGAL_DOCUMENT_DRAFT_CHANGED with the stored draftUpdatedAt and nothing is removed. Needs access to every site.',
        operationId: 'discardLegalDocumentDraft',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        querystring: zodSchema(discardQuery),
        response: { 200: itemResponse(changedItem), 404: notFound, 409: draftConflict },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      const { baseUpdatedAt } = request.query as z.infer<typeof discardQuery>;
      const base = baseUpdatedAt == null ? null : new Date(baseUpdatedAt);
      try {
        return await discardLegalDocumentDraft(key, base, getAuditActor(request));
      } catch (err) {
        if (err instanceof LegalDocumentDraftChangedError) {
          await reply.status(409).send({
            error: 'The draft changed since it was loaded: reload it before discarding it',
            code: 'LEGAL_DOCUMENT_DRAFT_CHANGED',
            draftUpdatedAt: iso(err.draftUpdatedAt),
          });
          return;
        }
        if (err instanceof LegalDocumentArchivedError) {
          await reply.status(409).send(DOCUMENT_ARCHIVED);
          return;
        }
        if (!(err instanceof LegalDocumentNotFoundError)) throw err;
        await reply.status(404).send(DOCUMENT_NOT_FOUND);
        return;
      }
    },
  );

  app.post(
    '/legal-documents/:key/versions',
    {
      onRequest: [authorize('legalDocuments:write')],
      bodyLimit: 2 * 1024 * 1024,
      schema: {
        tags: ['Settings'],
        summary: 'Publish a version of a legal document',
        description:
          'Publishes the next version (numbered under the document lock) and clears the draft. A published version never changes; a fix is a new version. A text that still holds a placeholder of the built-in template needs confirmPlaceholders. baseUpdatedAt and expectedNumber name what the editor loaded: when another user saved or discarded the draft or published a version since, the publish answers 409 LEGAL_DOCUMENT_DRAFT_CHANGED and nothing is published. Needs access to every site.',
        operationId: 'publishLegalDocumentVersion',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        body: zodSchema(publishBody),
        response: {
          201: itemResponse(versionDetail),
          400: publishBadRequest,
          404: notFound,
          409: draftConflict,
        },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      const body = request.body as z.infer<typeof publishBody>;
      const texts = textsInput(body.texts);
      const problems = legalTextsProblems(texts);
      if (body.changeNote.trim() === '') problems.push('change_note_required');
      if (problems.length > 0) {
        await reply.status(400).send({
          error: 'The version cannot be published: it needs an English text and a change note',
          code: 'VALIDATION_ERROR',
          details: { problems },
        });
        return;
      }
      // Template placeholders go out only on an explicit confirmation.
      const placeholders = legalTextsPlaceholders(texts);
      if (placeholders.length > 0 && body.confirmPlaceholders !== true) {
        await reply.status(400).send({
          error:
            'The text still holds placeholders of the built-in template. Confirm to publish them.',
          code: 'VALIDATION_ERROR',
          details: { problems: ['placeholders'], placeholders },
        });
        return;
      }
      const { userId } = request.user as { userId: string };
      let version;
      try {
        version = await publishLegalDocumentVersion({
          key,
          texts,
          requiresRenewal: body.requiresRenewal,
          changeNote: body.changeNote,
          publishedByUserId: userId,
          actor: getAuditActor(request),
          expected: {
            draftUpdatedAt: body.baseUpdatedAt == null ? null : new Date(body.baseUpdatedAt),
            number: body.expectedNumber,
          },
        });
      } catch (err) {
        if (err instanceof LegalDocumentNotFoundError) {
          await reply.status(404).send(DOCUMENT_NOT_FOUND);
          return;
        }
        if (err instanceof LegalDocumentArchivedError) {
          await reply.status(409).send(DOCUMENT_ARCHIVED);
          return;
        }
        if (!(err instanceof LegalDocumentDraftChangedError)) throw err;
        await reply.status(409).send({
          error: 'The document changed since it was loaded: reload it before publishing',
          code: 'LEGAL_DOCUMENT_DRAFT_CHANGED',
          draftUpdatedAt: iso(err.draftUpdatedAt),
        });
        return;
      }
      announceLegalDocumentsChange(request.log);
      const names = await publisherNames([version.publishedByUserId]);
      await reply.status(201).send({
        ...versionView(version, names),
        texts: version.texts as Record<string, string>,
      });
    },
  );

  app.patch(
    '/legal-documents/:key',
    {
      onRequest: [authorize('legalDocuments:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Update a legal document',
        description:
          'Sets what drivers do with the document (none, acknowledge or accept) and renames a document an operator added. The Terms of Service and the Privacy Policy keep their names: 400 LEGAL_DOCUMENT_SYSTEM. An archived document is read only: 409 LEGAL_DOCUMENT_ARCHIVED (also for a draft save or discard and a publish). The key never changes. Needs access to every site.',
        operationId: 'updateLegalDocument',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        body: zodSchema(updateBody),
        response: {
          200: itemResponse(updateItem),
          400: badRequestWith(
            'Invalid names, or the names of a system document',
            [ERROR_CODES.VALIDATION_ERROR, ERROR_CODES.LEGAL_DOCUMENT_SYSTEM],
            {
              details: z
                .object({
                  problems: z
                    .array(z.string())
                    .describe('name_required or name_too_long:<language>'),
                })
                .loose()
                .describe('Why the names were refused'),
            },
          ),
          404: notFound,
          409: archivedConflict,
        },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      const body = request.body as z.infer<typeof updateBody>;
      const doc = await getLegalDocument(key);
      if (doc == null) {
        await reply.status(404).send(DOCUMENT_NOT_FOUND);
        return;
      }
      if (body.names != null) {
        const names = namesInput(body.names);
        const problems = legalNamesProblems(names);
        if (problems.length > 0) {
          await reply.status(400).send({
            error: 'The document needs a name in at least one language',
            code: 'VALIDATION_ERROR',
            details: { problems },
          });
          return;
        }
      }
      let changed = false;
      try {
        // Names and requirement in one transaction: an archive or a refusal
        // between them never leaves half the change stored.
        const result = await updateLegalDocument(
          key,
          {
            ...(body.names != null ? { names: namesInput(body.names) } : {}),
            ...(body.base != null ? { baseNames: namesInput(body.base.names) } : {}),
            ...(body.requirement != null ? { requirement: body.requirement } : {}),
          },
          getAuditActor(request),
        );
        changed = result.changed;
      } catch (err) {
        if (err instanceof LegalDocumentSystemError) {
          await reply.status(400).send({
            error: 'The Terms of Service and the Privacy Policy cannot be renamed',
            code: 'LEGAL_DOCUMENT_SYSTEM',
          });
          return;
        }
        if (err instanceof LegalDocumentArchivedError) {
          await reply.status(409).send(DOCUMENT_ARCHIVED);
          return;
        }
        // Two people each removed a name, and none would be left.
        if (err instanceof LegalDocumentNamesError) {
          await reply.status(400).send({
            error: 'The document needs a name in at least one language',
            code: 'VALIDATION_ERROR',
            details: { problems: err.problems },
          });
          return;
        }
        if (!(err instanceof LegalDocumentNotFoundError)) throw err;
        await reply.status(404).send(DOCUMENT_NOT_FOUND);
        return;
      }
      if (changed) announceLegalDocumentsChange(request.log);
      const stored = await getLegalDocument(key);
      return {
        changed,
        requirement: (stored?.requirement ?? doc.requirement) as LegalRequirement,
      };
    },
  );

  app.get(
    '/drivers/:id/legal-acceptances',
    {
      onRequest: [authorize('legalDocuments:read', 'drivers:read')],
      schema: {
        tags: ['Drivers'],
        summary: "A driver's legal document acceptances",
        description:
          "Each active document's status for the driver (the current version, the driver's newest answer, whether the current version is owed) and every answer the driver gave, newest first, archived documents included, with the channel, and the IP address and user agent for users with access to every site. Needs legalDocuments:read and drivers:read; like the driver page, any site access.",
        operationId: 'getDriverLegalAcceptances',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverParams),
        response: {
          200: itemResponse(driverLegalItem),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      // Drivers are company-wide, so every driver page reader sees the answers; the IP address
      // and user agent are evidence kept for users with access to every site.
      const { id } = request.params as z.infer<typeof driverParams>;
      const { userId } = request.user as { userId: string };
      const [driver] = await db.select({ id: drivers.id }).from(drivers).where(eq(drivers.id, id));
      if (driver == null) {
        await reply.status(404).send(DRIVER_NOT_FOUND);
        return;
      }
      const [current, history, showEvidence] = await Promise.all([
        getCurrentLegalVersions(),
        listDriverLegalAcceptances(id),
        isAllSiteUser(userId),
      ]);
      // Answers of an earlier round (before a reclaimed address) stay in the history only.
      const counting = history.filter((h) => h.counts);
      const owed = owedLegalDocuments(
        [...current.values()],
        counting.map((h) => ({
          documentKey: h.documentKey,
          versionNumber: h.versionNumber,
          kind: h.kind,
        })),
      );
      return {
        documents: [...current.values()].map((doc) => {
          const newest = counting.find((h) => h.documentKey === doc.key);
          return {
            key: doc.key,
            names: doc.names,
            requirement: doc.requirement,
            currentVersion:
              doc.current == null
                ? null
                : {
                    id: doc.current.id,
                    number: doc.current.number,
                    publishedAt: doc.current.publishedAt.toISOString(),
                  },
            accepted:
              newest == null
                ? null
                : {
                    versionNumber: newest.versionNumber,
                    kind: newest.kind,
                    acceptedAt: newest.acceptedAt.toISOString(),
                  },
            owed: owed.some((o) => o.key === doc.key),
          };
        }),
        history: history.map((h) => ({
          id: h.id,
          documentKey: h.documentKey,
          documentNames: h.documentNames,
          documentArchived: h.documentArchived,
          versionId: h.versionId,
          versionNumber: h.versionNumber,
          kind: h.kind,
          channel: h.channel,
          ipAddress: showEvidence ? h.ipAddress : null,
          userAgent: showEvidence ? h.userAgent : null,
          acceptedAt: h.acceptedAt.toISOString(),
        })),
      };
    },
  );
}
