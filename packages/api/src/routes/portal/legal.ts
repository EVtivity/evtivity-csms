// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  acceptLegalDocumentVersion,
  getCurrentLegalVersions,
  LegalDocumentNotFoundError,
  LegalAcceptanceSessionEndedError,
  LegalDocumentVersionStaleError,
  listDriverLegalAcceptances,
  owedLegalDocumentsForDriver,
} from '@evtivity/database';
import { owedLegalDocuments } from '@evtivity/lib/legal-acceptance';
import { UI_LANGUAGES, type UiLanguage } from '@evtivity/lib/languages';
import { LEGAL_REQUIREMENTS, legalNameFor, legalTextFor } from '@evtivity/lib/legal-documents';
import { zodSchema } from '../../lib/zod-schema.js';
import { errorResponse, errorWith, itemResponse } from '../../lib/response-schemas.js';
import { ERROR_CODES } from '../../lib/error-codes.generated.js';
import { isMobileClient } from '../../lib/driver-session.js';
import type { DriverJwtPayload } from '../../plugins/auth.js';
import { owedForClients, owedItem } from '../../lib/legal-owed-item.js';

const langQuery = z.object({
  lang: z
    .enum(UI_LANGUAGES)
    .optional()
    .describe(
      'Language of the names and texts; a document without it shows its English name and text. Default en',
    ),
});

const acceptBody = z.object({
  documentKey: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe('The key of the document answered (GET /v1/portal/legal, documents[].key)'),
  documentType: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'The key under its earlier name, sent by clients written before operators could add documents (terms_of_service or privacy_policy); documentKey wins when both are sent',
    ),
  versionId: z
    .string()
    .min(1)
    .max(64)
    .describe(
      'The id of the version the driver read (the current version from GET /v1/portal/legal)',
    ),
});

const currentVersionItem = z
  .object({
    id: z.string().describe('Version id'),
    number: z.number().int().describe('Version number'),
    publishedAt: z.string().describe('When the version was published (ISO 8601)'),
  })
  .loose();

const publicDocumentItem = z
  .object({
    key: z.string().describe('The key of the document'),
    type: z
      .string()
      .describe('The same as key, kept for clients written before operators could add documents'),
    name: z.string().describe('The name of the document in the requested language, else English'),
    system: z
      .boolean()
      .describe('Terms of Service or Privacy Policy; their public pages stay at their own paths'),
    requirement: z
      .enum(LEGAL_REQUIREMENTS)
      .describe('none: shown only; acknowledge: confirm having read it; accept: agree to it'),
    current: currentVersionItem
      .nullable()
      .describe('The current version, null while none is published'),
  })
  .loose();

const publicLegalResponse = z
  .object({
    documents: z
      .array(publicDocumentItem)
      .describe('The active documents in their order (archived documents are left out)'),
    owed: z
      .array(owedItem)
      .describe(
        'What a new account or a guest must accept or acknowledge: send each versionId with the registration or the guest checkout',
      ),
  })
  .loose();

const acceptanceItem = z
  .object({
    versionId: z.string().describe('The version answered'),
    versionNumber: z.number().int().describe('Its number'),
    kind: z.enum(['accepted', 'acknowledged']).describe('What the driver did'),
    acceptedAt: z.string().describe('When (ISO 8601)'),
  })
  .loose();

const driverDocumentItem = publicDocumentItem
  .extend({
    current: currentVersionItem
      .extend({
        html: z
          .string()
          .describe('The version text in the requested language, else its English text'),
      })
      .loose()
      .nullable()
      .describe('The current version with its text, null while none is published'),
    acceptance: acceptanceItem
      .nullable()
      .describe("The driver's newest answer to this document, null when never answered"),
    owed: z.boolean().describe('The driver must answer the current version before going on'),
  })
  .loose();

const driverLegalResponse = z
  .object({
    documents: z
      .array(driverDocumentItem)
      .describe('The active documents in their order (archived documents are left out)'),
    owed: z.array(owedItem).describe('What the driver must still accept or acknowledge'),
  })
  .loose();

const acceptResponse = z
  .object({
    documentKey: z.string().describe('The key of the document answered'),
    documentType: z.string().describe('The same as documentKey, for older clients'),
    versionId: z.string(),
    versionNumber: z.number().int(),
    kind: z.enum(['accepted', 'acknowledged']),
    recorded: z
      .boolean()
      .describe('False when the driver had already answered this version (nothing written)'),
    owed: z.array(owedItem).describe('What the driver still owes after this answer'),
  })
  .loose();

const unavailable = {
  ...errorResponse,
  description: 'The legal documents cannot be read right now (LEGAL_ACCEPTANCE_UNAVAILABLE)',
};
const UNAVAILABLE = {
  error: 'The legal documents cannot be checked right now. Try again shortly.',
  code: 'LEGAL_ACCEPTANCE_UNAVAILABLE',
} as const;

/**
 * The legal documents for drivers and guests: the public current versions a
 * registration or guest checkout must answer, the signed-in driver's documents
 * with their acceptance, and the accept route. GET and accept are on the
 * allow list of the legal acceptance check, so a driver who owes a document
 * can read and answer it.
 */
export function portalLegalRoutes(app: FastifyInstance): void {
  app.get(
    '/portal/legal/current',
    {
      schema: {
        tags: ['Portal Auth'],
        summary: 'Current legal document versions for registration and guest checkout',
        description:
          'The active legal documents in their order (the Terms of Service, the Privacy Policy and the documents the operator added) with their name, requirement and current version, and what a new account or a guest owes. POST /v1/portal/auth/register and the guest checkout take each owed versionId with its key in legalAcceptances. The texts are served by GET /v1/portal/content/:key. 503 LEGAL_ACCEPTANCE_UNAVAILABLE when the documents cannot be read.',
        operationId: 'portalGetCurrentLegalVersions',
        security: [],
        querystring: zodSchema(langQuery),
        response: { 200: itemResponse(publicLegalResponse), 503: unavailable },
      },
    },
    async (request, reply) => {
      const lang: UiLanguage = (request.query as z.infer<typeof langQuery>).lang ?? 'en';
      try {
        const map = await getCurrentLegalVersions();
        return {
          documents: [...map.values()].map((doc) => ({
            key: doc.key,
            type: doc.key,
            name: legalNameFor(doc.names, lang, doc.key),
            system: doc.system,
            requirement: doc.requirement,
            current:
              doc.current == null
                ? null
                : {
                    id: doc.current.id,
                    number: doc.current.number,
                    publishedAt: doc.current.publishedAt.toISOString(),
                  },
          })),
          owed: owedForClients(owedLegalDocuments([...map.values()], [])),
        };
      } catch (err) {
        request.log.warn({ err }, 'Legal document versions read failed');
        await reply.status(503).send(UNAVAILABLE);
        return;
      }
    },
  );

  app.get(
    '/portal/legal',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Driver'],
        summary: "The legal documents with the driver's acceptance",
        description:
          "Each active document in its order with its name, requirement, its current version with the text in the requested language (else English), the driver's newest answer and whether the current version is owed. Open while the driver owes a document (the acceptance step and Legal Information read it). 503 LEGAL_ACCEPTANCE_UNAVAILABLE when the documents cannot be read.",
        operationId: 'portalGetLegalDocuments',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(langQuery),
        response: { 200: itemResponse(driverLegalResponse), 503: unavailable },
      },
    },
    async (request, reply) => {
      const { driverId } = request.user as DriverJwtPayload;
      const lang: UiLanguage = (request.query as z.infer<typeof langQuery>).lang ?? 'en';
      try {
        const [map, answers, owed] = await Promise.all([
          getCurrentLegalVersions(),
          listDriverLegalAcceptances(driverId),
          owedLegalDocumentsForDriver(driverId),
        ]);
        return {
          documents: [...map.values()].map((doc) => {
            // Answers of an earlier round (before a reclaimed address) no longer count.
            const newest = answers.find((a) => a.counts && a.documentKey === doc.key);
            return {
              key: doc.key,
              type: doc.key,
              name: legalNameFor(doc.names, lang, doc.key),
              system: doc.system,
              requirement: doc.requirement,
              current:
                doc.current == null
                  ? null
                  : {
                      id: doc.current.id,
                      number: doc.current.number,
                      publishedAt: doc.current.publishedAt.toISOString(),
                      html: legalTextFor(doc.current.texts, lang),
                    },
              acceptance:
                newest == null
                  ? null
                  : {
                      versionId: newest.versionId,
                      versionNumber: newest.versionNumber,
                      kind: newest.kind,
                      acceptedAt: newest.acceptedAt.toISOString(),
                    },
              owed: owed.some((o) => o.key === doc.key),
            };
          }),
          owed: owedForClients(owed),
        };
      } catch (err) {
        request.log.warn({ err, driverId }, 'Driver legal documents read failed');
        await reply.status(503).send(UNAVAILABLE);
        return;
      }
    },
  );

  app.post(
    '/portal/legal/accept',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Driver'],
        summary: 'Accept or acknowledge the current version of a legal document',
        description:
          "Records the driver's answer to the current version of the document named by documentKey (or documentType from older clients): accepted when the document requires acceptance, acknowledged otherwise, with the client's IP address and user agent. The version must be the current one: 409 LEGAL_DOCUMENT_VERSION_STALE with details.currentVersion when a newer version replaced it (read GET /v1/portal/legal again). 404 LEGAL_DOCUMENT_NOT_FOUND when no active document has the key (an archived document is never answered). A second answer to the same version writes nothing (recorded false). Open while the driver owes a document.",
        operationId: 'portalAcceptLegalDocument',
        security: [{ bearerAuth: [] }],
        body: zodSchema(acceptBody),
        response: {
          200: itemResponse(acceptResponse),
          400: errorWith('Invalid body', [ERROR_CODES.VALIDATION_ERROR]),
          401: errorWith('The session ended before the answer was recorded', [
            ERROR_CODES.UNAUTHORIZED,
          ]),
          404: errorWith('No active document has the key', [ERROR_CODES.LEGAL_DOCUMENT_NOT_FOUND]),
          409: {
            ...errorResponse,
            description:
              'The version is not the current one (LEGAL_DOCUMENT_VERSION_STALE, details.currentVersion: { id, number } or null)',
          },
        },
      },
    },
    async (request, reply) => {
      const { driverId } = request.user as DriverJwtPayload;
      const body = request.body as z.infer<typeof acceptBody>;
      const documentKey = body.documentKey ?? body.documentType;
      if (documentKey == null) {
        await reply
          .status(400)
          .send({ error: 'documentKey is required', code: 'VALIDATION_ERROR' });
        return;
      }
      try {
        const result = await acceptLegalDocumentVersion({
          driverId,
          documentKey,
          versionId: body.versionId,
          evidence: {
            channel: isMobileClient(request) ? 'app' : 'portal',
            ipAddress: request.ip,
            userAgent: request.headers['user-agent'] ?? null,
          },
          actor: { actor: 'driver', actorDriverId: driverId },
          sessionVersion: (request.user as DriverJwtPayload).sv ?? 0,
        });
        return {
          documentKey,
          documentType: documentKey,
          versionId: body.versionId,
          versionNumber: result.versionNumber,
          kind: result.kind,
          recorded: result.recorded,
          owed: owedForClients(await owedLegalDocumentsForDriver(driverId)),
        };
      } catch (err) {
        if (err instanceof LegalDocumentNotFoundError) {
          await reply
            .status(404)
            .send({ error: 'Legal document not found', code: 'LEGAL_DOCUMENT_NOT_FOUND' });
          return;
        }
        if (err instanceof LegalAcceptanceSessionEndedError) {
          await reply.status(401).send({ error: 'Session ended', code: 'UNAUTHORIZED' });
          return;
        }
        if (!(err instanceof LegalDocumentVersionStaleError)) throw err;
        await reply.status(409).send({
          error: 'A newer version of the document was published. Read it and answer again.',
          code: 'LEGAL_DOCUMENT_VERSION_STALE',
          details: { currentVersion: err.current },
        });
        return;
      }
    },
  );
}
