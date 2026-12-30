// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db, getCompanyCountry, invoiceAssets } from '@evtivity/database';
import { AppError } from '@evtivity/lib';
import { INVOICE_LANGUAGES } from '@evtivity/lib/invoice-labels';
import {
  INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES,
  LETTERHEAD_REMOVED_KINDS,
} from '@evtivity/lib/invoice-template-document';
import { INVOICE_PREVIEW_PROBLEMS_HEADER } from '@evtivity/lib/invoice-template-rules';
import {
  INVOICE_NUMBER_PATTERN_MAX_LENGTH,
  INVOICE_NUMBER_RESETS,
  INVOICE_NUMBER_START_MAX,
} from '@evtivity/lib/invoice-number-pattern';
import { LETTERHEAD_MAX_BYTES } from '@evtivity/services/invoice-letterhead';
import { INVOICE_SAMPLE_KINDS } from '@evtivity/services/invoice-sample';
import {
  InvoiceNumberPatternOverlapError,
  InvoiceTemplateProblemsError,
  archiveTemplate,
  checkPreviewDocument,
  checkTemplateNumbering,
  createTemplate,
  getTemplate,
  listTemplates,
  readTemplateFacts,
  restoreTemplate,
  saveTemplate,
  setDefaultTemplate,
} from '@evtivity/services/invoice-template.service';
import {
  previewTemplateOnInvoice,
  previewTemplateOnSample,
} from '@evtivity/services/invoice-template-preview';
import { getInvoice } from '@evtivity/services/invoice.service';
import { SNAPSHOT_SETTING_KEYS } from '@evtivity/services/invoice-snapshot';
import { zodSchema } from '../lib/zod-schema.js';
import { arrayResponse, badRequestWith, errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { isAllSiteUser } from '../lib/site-access.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { getObjectStorage } from '../services/storage.service.js';
import { normalizeSettingForPreview } from './settings.js';
import {
  confirmLetterheadUpload,
  isOwnLetterheadKey,
  letterheadRejected,
  requestLetterheadUpload,
} from '../services/invoice-letterhead-upload.js';

const SHA256 = /^[0-9a-f]{64}$/;
/** Longest render the preview may take before it is logged. */
const PREVIEW_SLOW_MS = 2_000;
/** A real invoice the preview renders has at most this many lines. */
const PREVIEW_MAX_LINES = 500;

const idParams = z.object({
  id: z.string().min(1).max(64).describe('Invoice template ID (ivt_...)'),
});

const templateSummary = z
  .object({
    id: z.string().describe('Invoice template ID'),
    name: z.string().describe('Template name'),
    isSystem: z
      .boolean()
      .describe('A built-in template (Standard or Modern); it cannot be archived or renamed'),
    isDefault: z.boolean().describe('The template of every invoice without an assigned template'),
    archivedAt: z.string().nullable().describe('When the template was archived; null while live'),
    revision: z.number().int().nullable().describe('Number of the current revision'),
    style: z.string().nullable().describe('Style of the current revision: classic or modern'),
    updatedAt: z.string().describe('When the template last changed'),
    exemptionNoteMissing: z
      .boolean()
      .describe(
        'True when the template issues invoices (the default, or assigned to a fleet or driver), an active tariff bills at 0 % tax and its invoice rules profile needs an exemption note one of its languages lacks; the next save of the template is refused until the note is filled in; such invoices still issue, with an operator alert, but no e-invoice is made for them',
      ),
  })
  .loose();

const templateDetail = templateSummary
  .extend({
    currentRevision: z
      .object({
        id: z.string().describe('Revision ID (ivr_...)'),
        revision: z.number().int().describe('Revision number, 1 for the first save'),
        document: z
          .record(z.string(), z.unknown())
          .describe(
            'The template document: style, colors, font, number format, blocks, columns, labels and texts per invoice language',
          ),
        letterheadSha256: z.string().nullable().describe('SHA-256 of the letterhead PDF, or null'),
      })
      .loose()
      .describe('The revision new invoices are issued with'),
    warnings: z
      .array(z.string())
      .describe(
        'What the current revision keeps but the operator should know (rules_warning:<item> for a warn item of its invoice rules profile, empty exemption notes while a tariff bills at 0 % tax, seller details on the letterhead)',
      ),
    zeroRateInUse: z
      .boolean()
      .describe(
        'True while an active tariff bills at 0 % tax (a rate of 0 or none), so invoices can print the exemption note, and a save under the EU or German rules needs it in every invoice language',
      ),
    companyCountry: z
      .string()
      .nullable()
      .describe(
        'The company country (ISO 3166-1 alpha-2), which picks the invoice rules profile of a template on auto; null when unset',
      ),
    companyCurrency: z
      .string()
      .describe(
        'The company currency (ISO 4217), which the currency item of the invoice rules profile compares with the national currency',
      ),
    assignedFleets: z.number().int().describe('Fleets whose invoices use this template'),
    assignedDrivers: z.number().int().describe('Drivers whose invoices use this template'),
  })
  .loose();

const createBody = z.object({
  name: z.string().min(1).max(100).describe('Name of the new template'),
  fromTemplateId: z
    .string()
    .min(1)
    .max(64)
    .describe(
      'Template whose current document the new template starts from (ivt_000000000001 Standard, ivt_000000000002 Modern, or any other)',
    ),
});

const saveBody = z.object({
  name: z.string().min(1).max(100).optional().describe('New name; system templates keep theirs'),
  document: z
    .record(z.string(), z.unknown())
    .describe(
      'The whole template document; refused with VALIDATION_ERROR and details.problems when the save rules refuse it',
    ),
  letterheadSha256: z
    .string()
    .regex(SHA256)
    .nullable()
    .describe('SHA-256 of a letterhead uploaded through the letterhead routes, or null for none'),
  base: z
    .object({
      name: z.string().max(100).optional().describe('The name the caller loaded'),
      document: z.record(z.string(), z.unknown()).describe('The document the caller loaded'),
      letterheadSha256: z.string().nullable().describe('The letterhead the caller loaded'),
    })
    .optional()
    .describe(
      'What the caller loaded. With it only the differences from it are saved, on top of the current revision, so what somebody else saved meanwhile stays. Left out, the body replaces the template',
    ),
});

const numberingBody = z.object({
  templateId: z
    .string()
    .max(64)
    .optional()
    .describe('The template being edited: its own current numbering is not an overlap'),
  numbering: z
    .object({
      invoicePattern: z
        .string()
        .max(INVOICE_NUMBER_PATTERN_MAX_LENGTH)
        .describe('Invoice number pattern, for example INV-{YYYY}{MM}-{SEQ:4}'),
      creditNotePattern: z
        .string()
        .max(INVOICE_NUMBER_PATTERN_MAX_LENGTH)
        .describe('Credit note number pattern, for example CN-{YYYY}{MM}-{SEQ:4}'),
      reset: z.enum(INVOICE_NUMBER_RESETS).describe('When the counter restarts'),
      startAt: z
        .number()
        .int()
        .min(1)
        .max(INVOICE_NUMBER_START_MAX)
        .describe('First counter value of the series and of each new period'),
    })
    .describe('The numbering of a template document'),
});

const numberingOverlap = z
  .object({
    pattern: z.string().describe('The checked pattern'),
    otherPattern: z.string().describe('The pattern of the other series or template'),
    example: z.string().describe('A number both patterns could issue'),
  })
  .loose();

const numberingCheck = z
  .object({
    problems: z.array(z.string()).describe('Save problems of the numbering'),
    overlap: numberingOverlap.nullable().describe('An overlap a save would refuse, else null'),
    next: z
      .object({
        invoice: z.string().describe('The next invoice number'),
        creditNote: z.string().describe('The next credit note number'),
      })
      .loose()
      .nullable()
      .describe('The next numbers, null while the numbering has problems'),
  })
  .loose();

const previewBody = z.object({
  document: z
    .record(z.string(), z.unknown())
    .describe('The template document to preview, saved or not'),
  language: z.enum(INVOICE_LANGUAGES).describe('Invoice language of the preview'),
  sample: z
    .enum(INVOICE_SAMPLE_KINDS)
    .optional()
    .describe(
      'Fictional invoice to render: driver, fleet, member, creditNote, small (at most 250 EUR) or long (40 lines). Default driver',
    ),
  invoiceId: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe('A real issued invoice to render instead of sample data; needs invoices:read'),
  letterheadSha256: z
    .string()
    .regex(SHA256)
    .nullable()
    .optional()
    .describe('Letterhead to lay under the pages'),
  sourcesOverride: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Unsaved company, bank, payment QR or PDF branding settings (key to value) the preview applies as a save would; a value a save refuses answers VALIDATION_ERROR',
    ),
});

const uploadUrlBody = z.object({
  contentType: z.literal('application/pdf').describe('Only PDF letterheads are accepted'),
  fileSize: z
    .number()
    .int()
    .min(1)
    .max(LETTERHEAD_MAX_BYTES)
    .describe('Size of the PDF in bytes, at most 2 MB'),
});

const confirmBody = z.object({
  s3Key: z.string().min(1).max(512).describe('The key the upload-url call returned'),
});

const uploadTicket = z
  .object({
    uploadUrl: z.string().describe('Where the browser uploads the PDF'),
    uploadMethod: z
      .enum(['POST', 'PUT'])
      .describe('POST: a form upload. PUT: the file as the body'),
    fields: z.record(z.string(), z.string()).describe('Form fields to send before the file (POST)'),
    uploadHeaders: z.record(z.string(), z.string()).describe('Headers to send with the PUT'),
    s3Key: z.string().describe('The key to name at confirm'),
  })
  .loose();

const letterheadItem = z
  .object({
    sha256: z
      .string()
      .describe('SHA-256 of the clean letterhead PDF; name it in the next template save'),
    byteSize: z.number().int().describe('Size of the clean PDF in bytes'),
    removed: z
      .array(z.enum(LETTERHEAD_REMOVED_KINDS))
      .describe(
        'What the cleaning took out of the uploaded PDF, each kind once, empty when nothing: links, forms, scripts, attachments, or annotations (comments and other objects placed on the page)',
      ),
  })
  .loose();

const NOT_FOUND = {
  error: 'Invoice template not found',
  code: 'INVOICE_TEMPLATE_NOT_FOUND',
} as const;
const notFound = errorWith('Invoice template not found', [ERROR_CODES.INVOICE_TEMPLATE_NOT_FOUND]);
const forbidden = errorWith('Needs access to every site', [ERROR_CODES.INSUFFICIENT_PERMISSIONS]);
const conflict = errorWith('The template is archived or in use', [
  ERROR_CODES.INVOICE_TEMPLATE_ARCHIVED,
  ERROR_CODES.INVOICE_TEMPLATE_IN_USE,
]);
const nameTaken = errorWith('Another invoice template has this name', [
  ERROR_CODES.INVOICE_TEMPLATE_NAME_TAKEN,
]);
const saveConflict = errorWith(
  'The template is archived, another template has the name, or its numbering overlaps another series (details names both patterns and an example number)',
  [
    ERROR_CODES.INVOICE_TEMPLATE_ARCHIVED,
    ERROR_CODES.INVOICE_TEMPLATE_NAME_TAKEN,
    ERROR_CODES.INVOICE_NUMBER_PATTERN_OVERLAP,
  ],
);
const problemsBadRequest = badRequestWith(
  'The template document is not valid',
  [ERROR_CODES.VALIDATION_ERROR],
  {
    details: z
      .object({ problems: z.array(z.string()).describe('Problem codes of the save rules') })
      .loose()
      .describe('Why the document was refused'),
  },
);

/** Templates are company-wide configuration: a site-restricted user gets 403. */
async function requireAllSites(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const { userId } = request.user as { userId: string };
  if (await isAllSiteUser(userId)) return true;
  await reply.status(403).send({
    error: 'Invoice templates need access to every site',
    code: 'INSUFFICIENT_PERMISSIONS',
  });
  return false;
}

/** Sends a service error as its reply; the save problems with their codes. */
async function sendServiceError(reply: FastifyReply, err: unknown): Promise<boolean> {
  if (err instanceof InvoiceTemplateProblemsError) {
    await reply.status(400).send({
      error: err.message,
      code: 'VALIDATION_ERROR',
      details: { problems: err.problems },
    });
    return true;
  }
  if (err instanceof InvoiceNumberPatternOverlapError) {
    await reply.status(409).send({
      error: err.message,
      code: 'INVOICE_NUMBER_PATTERN_OVERLAP',
      details: { ...err.overlap },
    });
    return true;
  }
  return false;
}

function perUser(scope: string, max: number) {
  return {
    max,
    timeWindow: '1 minute',
    keyGenerator: (request: FastifyRequest): string => {
      const user = request.user as { userId?: string } | undefined;
      return `${scope}:${user?.userId ?? request.ip}`;
    },
  };
}

export function invoiceTemplateRoutes(app: FastifyInstance): void {
  app.get(
    '/invoice-templates',
    {
      onRequest: [authorize('settings.invoiceTemplates:read')],
      schema: {
        tags: ['Invoices'],
        summary: 'List invoice templates',
        operationId: 'listInvoiceTemplates',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(
          z.object({
            includeArchived: z.boolean().optional().describe('Also list archived templates'),
          }),
        ),
        response: { 200: arrayResponse(templateSummary), 403: forbidden },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const { includeArchived } = request.query as { includeArchived?: boolean };
      return listTemplates({ includeArchived: includeArchived === true });
    },
  );

  app.get(
    '/invoice-templates/:id',
    {
      onRequest: [authorize('settings.invoiceTemplates:read')],
      schema: {
        tags: ['Invoices'],
        summary: 'Get an invoice template with its current revision',
        operationId: 'getInvoiceTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: { 200: itemResponse(templateDetail), 403: forbidden, 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const { id } = request.params as z.infer<typeof idParams>;
      const template = await getTemplate(id);
      if (template == null) {
        await reply.status(404).send(NOT_FOUND);
        return;
      }
      return template;
    },
  );

  app.post(
    '/invoice-templates',
    {
      onRequest: [authorize('settings.invoiceTemplates:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Create an invoice template from another template',
        operationId: 'createInvoiceTemplate',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createBody),
        response: {
          201: itemResponse(templateDetail),
          400: errorWith('Invalid body', [ERROR_CODES.VALIDATION_ERROR]),
          403: forbidden,
          404: notFound,
          409: nameTaken,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const body = request.body as z.infer<typeof createBody>;
      const created = await createTemplate(
        body.name.trim(),
        body.fromTemplateId,
        getAuditActor(request),
      );
      await reply.status(201).send(created);
    },
  );

  app.put(
    '/invoice-templates/:id',
    {
      onRequest: [authorize('settings.invoiceTemplates:write')],
      // The document, and the one the caller loaded (`base`).
      bodyLimit: 4 * INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES,
      schema: {
        tags: ['Invoices'],
        summary: 'Save an invoice template (appends a revision)',
        operationId: 'saveInvoiceTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        body: zodSchema(saveBody),
        response: {
          200: itemResponse(templateDetail),
          400: problemsBadRequest,
          403: forbidden,
          404: notFound,
          409: saveConflict,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const { id } = request.params as z.infer<typeof idParams>;
      const body = request.body as z.infer<typeof saveBody>;
      try {
        return await saveTemplate(
          id,
          {
            ...(body.name != null ? { name: body.name } : {}),
            document: body.document,
            letterheadSha256: body.letterheadSha256,
            ...(body.base != null ? { base: body.base } : {}),
          },
          getAuditActor(request),
        );
      } catch (err) {
        if (await sendServiceError(reply, err)) return;
        throw err;
      }
    },
  );

  app.put(
    '/invoice-templates/:id/default',
    {
      onRequest: [authorize('settings.invoiceTemplates:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Make an invoice template the default',
        operationId: 'setDefaultInvoiceTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          200: itemResponse(templateDetail),
          403: forbidden,
          404: notFound,
          409: conflict,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const { id } = request.params as z.infer<typeof idParams>;
      return setDefaultTemplate(id, getAuditActor(request));
    },
  );

  app.post(
    '/invoice-templates/:id/archive',
    {
      onRequest: [authorize('settings.invoiceTemplates:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Archive an invoice template',
        operationId: 'archiveInvoiceTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          200: itemResponse(templateDetail),
          403: forbidden,
          404: notFound,
          409: conflict,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const { id } = request.params as z.infer<typeof idParams>;
      return archiveTemplate(id, getAuditActor(request));
    },
  );

  app.post(
    '/invoice-templates/:id/restore',
    {
      onRequest: [authorize('settings.invoiceTemplates:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Restore an archived invoice template',
        operationId: 'restoreInvoiceTemplate',
        security: [{ bearerAuth: [] }],
        params: zodSchema(idParams),
        response: {
          200: itemResponse(templateDetail),
          403: forbidden,
          404: notFound,
          409: nameTaken,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const { id } = request.params as z.infer<typeof idParams>;
      return restoreTemplate(id, getAuditActor(request));
    },
  );

  app.post(
    '/invoice-templates/numbering-check',
    {
      onRequest: [authorize('settings.invoiceTemplates:read')],
      config: { rateLimit: perUser('invoice-template-numbering', 60) },
      schema: {
        tags: ['Invoices'],
        summary: 'Check the invoice numbering of a template',
        description:
          'The save problems of the two number patterns, an overlap with another series or template that a save would refuse, and the next invoice and credit note numbers. Reads only, allocates nothing.',
        operationId: 'checkInvoiceTemplateNumbering',
        security: [{ bearerAuth: [] }],
        body: zodSchema(numberingBody),
        response: {
          200: itemResponse(numberingCheck),
          400: problemsBadRequest,
          403: forbidden,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const body = request.body as z.infer<typeof numberingBody>;
      return checkTemplateNumbering(body.numbering, body.templateId ?? null);
    },
  );

  app.post(
    '/invoice-templates/preview-pdf',
    {
      onRequest: [authorize('settings.invoiceTemplates:read')],
      bodyLimit: 128 * 1024,
      config: { rateLimit: perUser('invoice-template-preview', 30) },
      schema: {
        tags: ['Invoices'],
        summary: 'Render a template document as a PDF preview',
        description:
          'Renders the document with the invoice renderer on sample data or a real invoice. Never stored, never audited. Answers application/pdf. A document a save would refuse answers 400, except for columns too narrow on the measured sample invoice: the PDF renders and the X-Invoice-Template-Problems header lists those save problems (column_too_narrow:<key>, comma separated, empty when none).',
        operationId: 'previewInvoiceTemplate',
        security: [{ bearerAuth: [] }],
        body: zodSchema(previewBody),
        response: {
          200: {
            description:
              'The PDF (application/pdf). X-Invoice-Template-Problems lists the column width problems a save would refuse.',
            type: 'string',
            format: 'binary',
            headers: {
              [INVOICE_PREVIEW_PROBLEMS_HEADER]: {
                type: 'string',
                description:
                  'Measured column width problems a save would refuse (column_too_narrow:<key>), comma separated; empty when none',
              },
            },
          },
          400: problemsBadRequest,
          403: errorWith('Needs access to every site, or invoices:read for a real invoice', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Invoice not found', [ERROR_CODES.INVOICE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const body = request.body as z.infer<typeof previewBody>;
      let document;
      let widthProblems: string[];
      try {
        if (body.letterheadSha256 != null) {
          const [asset] = await db
            .select({ kind: invoiceAssets.kind })
            .from(invoiceAssets)
            .where(eq(invoiceAssets.sha256, body.letterheadSha256));
          if (asset?.kind !== 'letterhead') {
            await reply.status(400).send({
              error: 'The letterhead does not exist',
              code: 'VALIDATION_ERROR',
              details: { problems: ['letterhead_not_found'] },
            });
            return;
          }
        }
        ({ document, widthProblems } = checkPreviewDocument(
          body.document,
          body.letterheadSha256 != null,
          await getCompanyCountry(),
          await readTemplateFacts(),
        ));
      } catch (err) {
        if (await sendServiceError(reply, err)) return;
        throw err;
      }

      const settingsOverride: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(body.sourcesOverride ?? {})) {
        const normalized = SNAPSHOT_SETTING_KEYS.includes(key)
          ? normalizeSettingForPreview(key, value)
          : null;
        if (normalized == null) {
          await reply.status(400).send({
            error: `${key} is not a value a save would store`,
            code: 'VALIDATION_ERROR',
            details: { problems: [`invalid_setting:${key}`] },
          });
          return;
        }
        settingsOverride[key] = normalized.value;
      }

      const input = {
        document,
        language: body.language,
        letterheadSha256: body.letterheadSha256 ?? null,
        settingsOverride,
      };
      const started = Date.now();
      let pdf: Buffer;
      if (body.invoiceId != null) {
        if (!(await requestHasPermission(request, 'invoices:read'))) {
          await reply.status(403).send({
            error: 'Previewing a real invoice needs invoices:read',
            code: 'INSUFFICIENT_PERMISSIONS',
          });
          return;
        }
        const detail = await getInvoice(body.invoiceId);
        if (detail == null || detail.invoice.issuedAt == null) {
          await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
          return;
        }
        if (detail.lineItems.length > PREVIEW_MAX_LINES) {
          await reply.status(400).send({
            error: `A preview renders invoices of at most ${String(PREVIEW_MAX_LINES)} lines`,
            code: 'VALIDATION_ERROR',
            details: { problems: ['too_many_lines'] },
          });
          return;
        }
        pdf = await previewTemplateOnInvoice(input, detail);
      } else {
        pdf = await previewTemplateOnSample(input, body.sample ?? 'driver');
      }
      const elapsed = Date.now() - started;
      if (elapsed > PREVIEW_SLOW_MS) {
        request.log.warn(
          { elapsedMs: elapsed, sample: body.sample ?? null, invoiceId: body.invoiceId ?? null },
          'Invoice template preview was slow',
        );
      }
      await reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', 'attachment; filename="invoice-preview.pdf"')
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .header(INVOICE_PREVIEW_PROBLEMS_HEADER, widthProblems.join(','))
        .send(pdf);
    },
  );

  app.post(
    '/invoice-templates/letterheads/upload-url',
    {
      onRequest: [authorize('settings.invoiceTemplates:write')],
      config: { rateLimit: perUser('invoice-letterhead-upload', 10) },
      schema: {
        tags: ['Invoices'],
        summary: 'Get an upload URL for an invoice letterhead PDF',
        operationId: 'createInvoiceLetterheadUploadUrl',
        security: [{ bearerAuth: [] }],
        body: zodSchema(uploadUrlBody),
        response: {
          200: itemResponse(uploadTicket),
          400: errorWith('Storage is not configured or the request is invalid', [
            ERROR_CODES.STORAGE_NOT_CONFIGURED,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          403: forbidden,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const body = request.body as z.infer<typeof uploadUrlBody>;
      const storage = await getObjectStorage();
      if (storage == null) {
        await reply
          .status(400)
          .send({ error: 'File storage is not configured', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }
      const { userId } = request.user as { userId: string };
      return requestLetterheadUpload(storage, userId, body.fileSize);
    },
  );

  app.post(
    '/invoice-templates/letterheads/confirm',
    {
      onRequest: [authorize('settings.invoiceTemplates:write')],
      config: { rateLimit: perUser('invoice-letterhead-confirm', 10) },
      schema: {
        tags: ['Invoices'],
        summary: 'Check and store an uploaded invoice letterhead',
        operationId: 'confirmInvoiceLetterhead',
        security: [{ bearerAuth: [] }],
        body: zodSchema(confirmBody),
        response: {
          200: itemResponse(letterheadItem),
          400: badRequestWith(
            'The letterhead was refused',
            [
              ERROR_CODES.INVOICE_LETTERHEAD_REJECTED,
              ERROR_CODES.INVOICE_LETTERHEAD_TOO_LARGE,
              ERROR_CODES.STORAGE_NOT_CONFIGURED,
            ],
            {
              details: z
                .object({
                  reason: z
                    .string()
                    .describe(
                      'Why: not_uploaded, not_a_pdf, encrypted, too_many_pages, unreadable, not_a4, active_content, not_own_upload',
                    ),
                })
                .loose()
                .optional()
                .describe('Why the letterhead was refused'),
            },
          ),
          403: forbidden,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSites(request, reply))) return;
      const body = request.body as z.infer<typeof confirmBody>;
      const { userId } = request.user as { userId: string };
      if (!isOwnLetterheadKey(userId, body.s3Key)) {
        await reply.status(400).send({
          error: 'The letterhead was refused',
          code: 'INVOICE_LETTERHEAD_REJECTED',
          details: { reason: 'not_own_upload' },
        });
        return;
      }
      const storage = await getObjectStorage();
      if (storage == null) {
        await reply
          .status(400)
          .send({ error: 'File storage is not configured', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }
      try {
        return await confirmLetterheadUpload(storage, body.s3Key, request.log);
      } catch (err) {
        if (err instanceof AppError && err.code === 'INVOICE_LETTERHEAD_REJECTED') {
          const reason = (err as ReturnType<typeof letterheadRejected>).reason;
          await reply.status(400).send({
            error: err.message,
            code: 'INVOICE_LETTERHEAD_REJECTED',
            details: { reason },
          });
          return;
        }
        throw err;
      }
    },
  );
}
