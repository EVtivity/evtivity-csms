// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  archiveLegalDocument,
  createLegalDocument,
  LegalDocumentKeyTakenError,
  LegalDocumentLimitError,
  LegalDocumentNotFoundError,
  LegalDocumentOrderError,
  LegalDocumentSystemError,
  reorderLegalDocuments,
  unarchiveLegalDocument,
} from '@evtivity/database';
import {
  isReservedLegalDocumentKey,
  isValidLegalDocumentKey,
  LEGAL_DOCUMENT_ACTIVE_LIMIT,
  LEGAL_DOCUMENT_KEY_MAX_LENGTH,
  legalNamesProblems,
} from '@evtivity/lib/legal-documents';
import { refuseUnmeantFields, zodSchema } from '../lib/zod-schema.js';
import { badRequestWith, errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { authorize } from '../middleware/rbac.js';
import {
  allSites,
  announceLegalDocumentsChange,
  DOCUMENT_NOT_FOUND,
  keyParams,
  namesInput,
  namesItem,
  namesSchema,
} from '../lib/legal-document-route-helpers.js';

const createBody = z.object({
  key: z
    .string()
    .min(2)
    .max(LEGAL_DOCUMENT_KEY_MAX_LENGTH)
    .regex(/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/)
    .describe(
      'The stable key, also the public page /legal/<key>: lower-case letters and digits, words joined by one hyphen or underscore, starting with a letter, 2 to 48 characters. It never changes',
    ),
  names: namesSchema,
});

const orderBody = z.object({
  keys: z
    .array(z.string().min(1).max(LEGAL_DOCUMENT_KEY_MAX_LENGTH))
    .min(1)
    .max(LEGAL_DOCUMENT_ACTIVE_LIMIT)
    .optional()
    .describe('Every active document key once, in the order drivers see them. Send this or `move`'),
  move: z
    .object({
      key: z.string().min(1).max(LEGAL_DOCUMENT_KEY_MAX_LENGTH).describe('The document to move'),
      by: z
        .union([z.literal(-1), z.literal(1)])
        .describe('-1: one place up, 1: one place down; at the end already it stays'),
    })
    .optional()
    .describe(
      'Moves one document from the order stored now, so a document somebody else moved meanwhile keeps its place',
    ),
});

const createdItem = z
  .object({
    id: z.string().describe('Document ID (ldc_...)'),
    key: z.string().describe('The stable key'),
    names: namesItem,
    requirement: z.enum(['none']).describe('A new document starts as Show Only'),
    sortOrder: z.number().int().describe('Its place, last of the active documents'),
  })
  .loose();

const changedItem = z
  .object({ changed: z.boolean().describe('False when the request changed nothing') })
  .loose();

const createBadRequest = badRequestWith(
  'Invalid key or names, a key in use, or the active document limit reached',
  [ERROR_CODES.VALIDATION_ERROR, ERROR_CODES.LEGAL_DOCUMENT_LIMIT],
  {
    details: z
      .object({
        problems: z
          .array(z.string())
          .optional()
          .describe(
            'key_invalid, key_reserved, key_taken, name_required or name_too_long:<language>',
          ),
        limit: z.number().int().optional().describe('With LEGAL_DOCUMENT_LIMIT: the limit'),
      })
      .loose()
      .describe('Why the document was refused'),
  },
);

const notFound = errorWith('Legal document not found', [
  ERROR_CODES.NOT_FOUND,
  ERROR_CODES.LEGAL_DOCUMENT_NOT_FOUND,
]);

async function sendLimit(reply: FastifyReply): Promise<void> {
  await reply.status(400).send({
    error: `At most ${String(LEGAL_DOCUMENT_ACTIVE_LIMIT)} legal documents can be active. Archive one first.`,
    code: 'LEGAL_DOCUMENT_LIMIT',
    details: { limit: LEGAL_DOCUMENT_ACTIVE_LIMIT },
  });
}

/**
 * The documents operators add: create, reorder, archive and bring back. The
 * Terms of Service and the Privacy Policy are never archived. Every route
 * needs access to every site and is audited by the writer.
 */
export function legalDocumentSetRoutes(app: FastifyInstance): void {
  app.post(
    '/legal-documents',
    {
      onRequest: [authorize('legalDocuments:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Add a legal document',
        description: `Adds a document with its key and names, as Show Only (nobody is asked until its requirement is set), last in the order. At most ${String(LEGAL_DOCUMENT_ACTIVE_LIMIT)} documents can be active: 400 LEGAL_DOCUMENT_LIMIT. A key another document holds, archived documents included, answers 400 VALIDATION_ERROR with problems key_taken. The public paths of the system documents (terms-of-service, privacy-policy) are reserved: problems key_reserved. Needs access to every site.`,
        operationId: 'createLegalDocument',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createBody),
        response: { 201: itemResponse(createdItem), 400: createBadRequest, 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const body = request.body as z.infer<typeof createBody>;
      const names = namesInput(body.names);
      const reserved = isReservedLegalDocumentKey(body.key);
      const problems = [
        ...(reserved ? ['key_reserved'] : isValidLegalDocumentKey(body.key) ? [] : ['key_invalid']),
        ...legalNamesProblems(names),
      ];
      if (problems.length > 0) {
        await reply.status(400).send({
          error: reserved
            ? `The key ${body.key} is reserved for the public page of a system document`
            : 'The document needs a valid key and a name in at least one language',
          code: 'VALIDATION_ERROR',
          details: { problems },
        });
        return;
      }
      try {
        const doc = await createLegalDocument({
          key: body.key,
          names,
          actor: getAuditActor(request),
        });
        announceLegalDocumentsChange(request.log);
        await reply.status(201).send({
          id: doc.id,
          key: doc.key,
          names,
          requirement: 'none',
          sortOrder: doc.sortOrder,
        });
      } catch (err) {
        if (err instanceof LegalDocumentLimitError) {
          await sendLimit(reply);
          return;
        }
        if (!(err instanceof LegalDocumentKeyTakenError)) throw err;
        await reply.status(400).send({
          error: 'Another legal document already uses this key',
          code: 'VALIDATION_ERROR',
          details: { problems: ['key_taken'] },
        });
        return;
      }
    },
  );

  app.put(
    '/legal-documents/order',
    {
      onRequest: [authorize('legalDocuments:write')],
      preValidation: [refuseUnmeantFields(orderBody)],
      schema: {
        tags: ['Settings'],
        summary: 'Reorder the legal documents',
        description:
          'Sets the order drivers see the active documents in (the acceptance step, registration, Legal Information). keys lists every active document once, or move names one active document; anything else answers 400 VALIDATION_ERROR. Needs access to every site.',
        operationId: 'reorderLegalDocuments',
        security: [{ bearerAuth: [] }],
        body: zodSchema(orderBody),
        response: {
          200: itemResponse(changedItem),
          400: errorWith(
            'Neither or both of keys and move, keys that do not list every active document once, or an unknown document',
            [ERROR_CODES.VALIDATION_ERROR],
          ),
          404: notFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { keys, move } = request.body as z.infer<typeof orderBody>;
      try {
        if ((keys == null) === (move == null)) throw new LegalDocumentOrderError();
        const order = move != null ? { move } : (keys ?? []);
        const result = await reorderLegalDocuments(order, getAuditActor(request));
        if (result.changed) announceLegalDocumentsChange(request.log);
        return result;
      } catch (err) {
        if (!(err instanceof LegalDocumentOrderError)) throw err;
        await reply.status(400).send({
          error: 'List every active legal document once, or move one of them',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
    },
  );

  app.post(
    '/legal-documents/:key/archive',
    {
      onRequest: [authorize('legalDocuments:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Archive a legal document',
        description:
          'Archives a document an operator added: drivers no longer see it or owe it; its versions and every acceptance stay. The Terms of Service and the Privacy Policy cannot be archived: 400 LEGAL_DOCUMENT_SYSTEM. Needs access to every site.',
        operationId: 'archiveLegalDocument',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        response: {
          200: itemResponse(changedItem),
          400: errorWith('A system document', [ERROR_CODES.LEGAL_DOCUMENT_SYSTEM]),
          404: notFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      try {
        const result = await archiveLegalDocument(key, getAuditActor(request));
        if (result.changed) announceLegalDocumentsChange(request.log);
        return result;
      } catch (err) {
        if (err instanceof LegalDocumentSystemError) {
          await reply.status(400).send({
            error: 'The Terms of Service and the Privacy Policy cannot be archived',
            code: 'LEGAL_DOCUMENT_SYSTEM',
          });
          return;
        }
        if (!(err instanceof LegalDocumentNotFoundError)) throw err;
        await reply.status(404).send(DOCUMENT_NOT_FOUND);
        return;
      }
    },
  );

  app.post(
    '/legal-documents/:key/unarchive',
    {
      onRequest: [authorize('legalDocuments:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Bring back an archived legal document',
        description: `Brings back an archived document with its versions, requirement and acceptances, last in the order; drivers owe it again when its requirement asks them to (GET .../publish-impact?change=unarchive counts them). At most ${String(LEGAL_DOCUMENT_ACTIVE_LIMIT)} documents can be active: 400 LEGAL_DOCUMENT_LIMIT. Needs access to every site.`,
        operationId: 'unarchiveLegalDocument',
        security: [{ bearerAuth: [] }],
        params: zodSchema(keyParams),
        response: {
          200: itemResponse(changedItem),
          400: badRequestWith(
            'The active document limit is reached',
            [ERROR_CODES.LEGAL_DOCUMENT_LIMIT],
            {
              details: z
                .object({ limit: z.number().int().describe('The limit') })
                .loose()
                .describe('The limit'),
            },
          ),
          404: notFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { key } = request.params as z.infer<typeof keyParams>;
      try {
        const result = await unarchiveLegalDocument(key, getAuditActor(request));
        if (result.changed) announceLegalDocumentsChange(request.log);
        return result;
      } catch (err) {
        if (err instanceof LegalDocumentLimitError) {
          await sendLimit(reply);
          return;
        }
        if (!(err instanceof LegalDocumentNotFoundError)) throw err;
        await reply.status(404).send(DOCUMENT_NOT_FOUND);
        return;
      }
    },
  );
}
