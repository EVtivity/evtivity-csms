// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { OCPI_KIND_TARIFF_BASE_ID_MAX } from '@evtivity/lib';
import { groupHasChargingTypeTariffs } from '../lib/ocpi-kind-tariff-id.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, sql, and, isNull, inArray, or } from 'drizzle-orm';
import {
  db,
  ocpiTariffMappings,
  tariffs,
  pricingGroups,
  ocpiPartners,
  pgErrorCode,
  PG_UNIQUE_VIOLATION,
  ocpiPartnerAuditLog,
  pricingGroupAuditLog,
  tariffAuditLog,
  writeAudit,
} from '@evtivity/database';
import { parseZodRequest, zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { authorize } from '../middleware/rbac.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { ocpiTariffMappingListSort } from '../lib/sorts/ocpi-tariff-mapping-list-sort.js';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { groupMappingTargets, publishOcpiTariffPush } from '../lib/ocpi-tariff-push.js';
import type { OcpiTariffPushTarget } from '../lib/ocpi-tariff-push.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { OCPI_OBJECT_ID_PATTERN, OCPI_OBJECT_ID_MESSAGE } from '../lib/ocpi-object-id.js';

interface MappingAuditState {
  id: number;
  ocpiTariffId: string;
  partnerId: string | null;
  tariffId: string | null;
  pricingGroupId: string | null;
}

/**
 * `tariff_mapping_changed` audit rows on every tariff, pricing group and
 * partner the mapping names before or after the change. A create has no
 * before, a delete no after; an update records the mapping id and the changed
 * fields only, and nothing when no field changed. Fail-open (writeAudit).
 */
async function writeTariffMappingAudit(
  request: FastifyRequest,
  before: MappingAuditState | null,
  after: MappingAuditState | null,
): Promise<void> {
  let auditBefore: Record<string, unknown> | null = before == null ? null : { ...before };
  let auditAfter: Record<string, unknown> | null = after == null ? null : { ...after };
  if (before != null && after != null) {
    const changedBefore: Record<string, unknown> = { id: before.id };
    const changedAfter: Record<string, unknown> = { id: after.id };
    for (const key of ['ocpiTariffId', 'partnerId', 'tariffId', 'pricingGroupId'] as const) {
      if (before[key] !== after[key]) {
        changedBefore[key] = before[key];
        changedAfter[key] = after[key];
      }
    }
    if (Object.keys(changedAfter).length === 1) return;
    auditBefore = changedBefore;
    auditAfter = changedAfter;
  }

  const ids = (key: 'tariffId' | 'pricingGroupId' | 'partnerId'): string[] => [
    ...new Set([before?.[key], after?.[key]].filter((v): v is string => v != null)),
  ];
  const targets = [
    ...ids('tariffId').map((id) => ({ table: tariffAuditLog, idColumn: 'tariff_id', id })),
    ...ids('pricingGroupId').map((id) => ({
      table: pricingGroupAuditLog,
      idColumn: 'pricing_group_id',
      id,
    })),
    ...ids('partnerId').map((id) => ({
      table: ocpiPartnerAuditLog,
      idColumn: 'ocpi_partner_id',
      id,
    })),
  ];
  const actor = getAuditActor(request);
  for (const target of targets) {
    await writeAudit(
      { table: target.table, idColumn: target.idColumn },
      {
        entityId: target.id,
        entityIdSnapshot: target.id,
        action: 'tariff_mapping_changed',
        ...actor,
        before: auditBefore,
        after: auditAfter,
      },
      db,
      request.log,
    );
  }
}

// A tariff mapping publishes one OCPI tariff to one partner (or every
// partner). The OCPI server generates the tariff from the internal tariff or
// pricing group the mapping selects: prices excluding tax, the tax rate as the
// VAT percentage, time prices per hour, the company currency, and, for a
// pricing group, each tariff's restrictions.
const tariffMappingItem = z
  .object({
    id: z.number().int().describe('Tariff mapping ID'),
    ocpiTariffId: z
      .string()
      .max(36)
      .describe('OCPI tariff id (Tariff.id) the partner sees, unique per partner'),
    partnerId: z
      .string()
      .nullable()
      .describe(
        'OCPI partner the tariff is published to, or null for every partner. A partner mapping replaces a mapping for every partner with the same OCPI tariff id',
      ),
    tariffId: z
      .string()
      .nullable()
      .describe(
        'Internal tariff the OCPI tariff is generated from (its prices, without restrictions), or null when a pricing group is selected',
      ),
    pricingGroupId: z
      .string()
      .nullable()
      .describe(
        'Internal pricing group the OCPI tariff is generated from (its active tariffs with their restrictions), or null when a tariff is selected',
      ),
    createdAt: z.coerce.date().describe('Timestamp when created'),
    updatedAt: z.coerce.date().describe('Timestamp when last modified'),
    tariffName: z.string().max(255).nullable().describe('Name of the selected internal tariff'),
    pricingGroupName: z.string().max(255).nullable().describe('Name of the selected pricing group'),
    partnerName: z
      .string()
      .max(255)
      .nullable()
      .describe('Display name of the OCPI partner, or null for every partner'),
  })
  .loose();

const tariffMappingQuery = paginationQuery.extend({
  partnerId: ID_PARAMS.ocpiPartnerId.optional().describe('Filter by OCPI partner ID'),
  ...ocpiTariffMappingListSort.query,
});

const tariffMappingParams = z.object({
  id: z.coerce.number().int().min(1).describe('Tariff mapping ID'),
});

const ocpiTariffIdField = z
  .string()
  .trim()
  .min(1)
  .max(36)
  .refine((v) => OCPI_OBJECT_ID_PATTERN.test(v), { error: OCPI_OBJECT_ID_MESSAGE })
  .describe(
    'OCPI tariff id (Tariff.id, CiString(36)): 1 to 36 letters, digits, hyphens, periods, underscores or tildes, unique per partner',
  );

const createTariffMappingBody = z.object({
  ocpiTariffId: ocpiTariffIdField,
  partnerId: ID_PARAMS.ocpiPartnerId
    .nullable()
    .optional()
    .describe('OCPI partner to publish to. Null or omitted publishes to every partner'),
  tariffId: ID_PARAMS.tariffId
    .nullable()
    .optional()
    .describe('Internal tariff to publish. Set exactly one of tariffId and pricingGroupId'),
  pricingGroupId: ID_PARAMS.pricingGroupId
    .nullable()
    .optional()
    .describe('Internal pricing group to publish. Set exactly one of tariffId and pricingGroupId'),
});

const updateTariffMappingBody = z.object({
  ocpiTariffId: ocpiTariffIdField.optional(),
  partnerId: ID_PARAMS.ocpiPartnerId
    .nullable()
    .optional()
    .describe('OCPI partner to publish to, or null for every partner. Omitted keeps it'),
  tariffId: ID_PARAMS.tariffId
    .nullable()
    .optional()
    .describe(
      'Internal tariff to publish. Setting it replaces the pricing group. Send at most one of tariffId and pricingGroupId',
    ),
  pricingGroupId: ID_PARAMS.pricingGroupId
    .nullable()
    .optional()
    .describe(
      'Internal pricing group to publish. Setting it replaces the tariff. Send at most one of tariffId and pricingGroupId',
    ),
});

const mappingSelect = {
  id: ocpiTariffMappings.id,
  ocpiTariffId: ocpiTariffMappings.ocpiTariffId,
  partnerId: ocpiTariffMappings.partnerId,
  tariffId: ocpiTariffMappings.tariffId,
  pricingGroupId: ocpiTariffMappings.pricingGroupId,
  createdAt: ocpiTariffMappings.createdAt,
  updatedAt: ocpiTariffMappings.updatedAt,
  tariffName: tariffs.name,
  pricingGroupName: pricingGroups.name,
  partnerName: ocpiPartners.name,
};

function selectMappings() {
  return db
    .select(mappingSelect)
    .from(ocpiTariffMappings)
    .leftJoin(tariffs, eq(ocpiTariffMappings.tariffId, tariffs.id))
    .leftJoin(pricingGroups, eq(ocpiTariffMappings.pricingGroupId, pricingGroups.id))
    .leftJoin(ocpiPartners, eq(ocpiTariffMappings.partnerId, ocpiPartners.id));
}

async function loadMapping(id: number) {
  const [mapping] = await selectMappings().where(eq(ocpiTariffMappings.id, id));
  return mapping ?? null;
}

async function sendValidationError(
  reply: FastifyReply,
  error: string,
  details: Record<string, string>,
): Promise<void> {
  await reply.status(400).send({ error, code: 'VALIDATION_ERROR', details });
}

type TariffIdRefusal =
  | 'OCPI_TARIFF_ID_TAKEN'
  | 'OCPI_TARIFF_ID_TOO_LONG_FOR_GROUP'
  | 'OCPI_TARIFF_ID_COLLISION';

/** Refuses the OCPI tariff id with a code of its own, so the form names the real reason. */
async function refuseTariffId(
  reply: FastifyReply,
  error: string,
  code: TariffIdRefusal,
): Promise<void> {
  await reply.status(400).send({ error, code, field: 'ocpiTariffId' });
}

const mappingRefused = errorWith(
  'Validation error, or the OCPI tariff id cannot be used',
  [
    ERROR_CODES.VALIDATION_ERROR,
    ERROR_CODES.OCPI_TARIFF_ID_TAKEN,
    ERROR_CODES.OCPI_TARIFF_ID_TOO_LONG_FOR_GROUP,
    ERROR_CODES.OCPI_TARIFF_ID_COLLISION,
  ],
  { field: z.string().optional().describe('The refused field (ocpiTariffId)') },
);

/** 404 response sent when the selected source or partner does not exist. */
async function checkReferences(
  reply: FastifyReply,
  refs: { tariffId?: string | null; pricingGroupId?: string | null; partnerId?: string | null },
): Promise<boolean> {
  if (refs.tariffId != null) {
    const [row] = await db
      .select({ id: tariffs.id })
      .from(tariffs)
      .where(eq(tariffs.id, refs.tariffId))
      .limit(1);
    if (row == null) {
      await reply.status(404).send({ error: 'Tariff not found', code: 'TARIFF_NOT_FOUND' });
      return false;
    }
  }
  if (refs.pricingGroupId != null) {
    const [row] = await db
      .select({ id: pricingGroups.id })
      .from(pricingGroups)
      .where(eq(pricingGroups.id, refs.pricingGroupId))
      .limit(1);
    if (row == null) {
      await reply
        .status(404)
        .send({ error: 'Pricing group not found', code: 'PRICING_GROUP_NOT_FOUND' });
      return false;
    }
  }
  if (refs.partnerId != null) {
    const [row] = await db
      .select({ id: ocpiPartners.id })
      .from(ocpiPartners)
      .where(eq(ocpiPartners.id, refs.partnerId))
      .limit(1);
    if (row == null) {
      await reply.status(404).send({ error: 'Partner not found', code: 'PARTNER_NOT_FOUND' });
      return false;
    }
  }
  return true;
}

/** True when another mapping already publishes this OCPI tariff id to the same partner scope. */
async function ocpiTariffIdTaken(
  ocpiTariffId: string,
  partnerId: string | null,
  exceptId?: number,
): Promise<boolean> {
  const rows = await db
    .select({ id: ocpiTariffMappings.id })
    .from(ocpiTariffMappings)
    .where(
      and(
        eq(ocpiTariffMappings.ocpiTariffId, ocpiTariffId),
        partnerId == null
          ? isNull(ocpiTariffMappings.partnerId)
          : eq(ocpiTariffMappings.partnerId, partnerId),
      ),
    );
  return rows.some((r) => r.id !== exceptId);
}

const OCPI_TARIFF_ID_TAKEN =
  'This OCPI tariff ID is already in use for this partner, or for all partners. Use another ID.';
const OCPI_KIND_ID_TOO_LONG = `A pricing group with AC or DC tariffs is published as <id>-AC and <id>-DC, so its OCPI tariff id holds at most ${String(OCPI_KIND_TARIFF_BASE_ID_MAX)} characters`;

/** D-C: a group with AC or DC tariffs needs an OCPI id of at most 33 characters. */
async function kindIdTooLong(
  pricingGroupId: string | null,
  ocpiTariffId: string,
): Promise<boolean> {
  if (pricingGroupId == null || ocpiTariffId.length <= OCPI_KIND_TARIFF_BASE_ID_MAX) return false;
  return groupHasChargingTypeTariffs(db, pricingGroupId);
}
const OCPI_KIND_ID_COLLISION =
  'This OCPI tariff ID conflicts with another one: a pricing group with AC or DC tariffs is published under its ID with -AC and -DC at the end. Use another ID.';
const KIND_ID_SUFFIXES = ['-AC', '-DC'] as const;

/**
 * True when the id would be published twice to one partner: it is the
 * `<id>-AC` or `<id>-DC` of another pricing group mapping, or this pricing
 * group mapping's `-AC` or `-DC` id is another mapping's id. A global mapping
 * reaches every partner, so it is compared with every mapping.
 */
async function kindIdCollision(
  ocpiTariffId: string,
  partnerId: string | null,
  pricingGroupId: string | null,
  exceptId?: number,
): Promise<boolean> {
  const base = KIND_ID_SUFFIXES.some((suffix) => ocpiTariffId.endsWith(suffix))
    ? ocpiTariffId.slice(0, -3)
    : null;
  const kindIds = pricingGroupId != null ? KIND_ID_SUFFIXES.map((x) => `${ocpiTariffId}${x}`) : [];
  const candidates = [...(base != null && base !== '' ? [base] : []), ...kindIds];
  if (candidates.length === 0) return false;
  const rows = await db
    .select({
      id: ocpiTariffMappings.id,
      ocpiTariffId: ocpiTariffMappings.ocpiTariffId,
      pricingGroupId: ocpiTariffMappings.pricingGroupId,
    })
    .from(ocpiTariffMappings)
    .where(
      and(
        inArray(ocpiTariffMappings.ocpiTariffId, candidates),
        partnerId == null
          ? undefined
          : or(isNull(ocpiTariffMappings.partnerId), eq(ocpiTariffMappings.partnerId, partnerId)),
      ),
    );
  return rows.some(
    (r) => r.id !== exceptId && (r.ocpiTariffId !== base || r.pricingGroupId != null),
  );
}

/**
 * The push targets of a created, changed or deleted mapping. A partner's own
 * mapping replaces the one for every partner with the same id, so that one's
 * per-kind ids and connector tariffs change for this partner too.
 */
async function changedTargets(mapping: OcpiTariffPushTarget): Promise<OcpiTariffPushTarget[]> {
  const targets = mapping.pricingGroupId != null ? groupMappingTargets(mapping) : [mapping];
  if (mapping.partnerId == null) return targets;
  const [general] = await db
    .select({
      tariffId: ocpiTariffMappings.tariffId,
      pricingGroupId: ocpiTariffMappings.pricingGroupId,
    })
    .from(ocpiTariffMappings)
    .where(
      and(
        eq(ocpiTariffMappings.ocpiTariffId, mapping.ocpiTariffId),
        isNull(ocpiTariffMappings.partnerId),
      ),
    )
    .limit(1);
  if (general == null) return targets;
  const replaced = { ...mapping, ...general };
  return [
    ...targets,
    ...(general.pricingGroupId != null ? groupMappingTargets(replaced) : [replaced]),
  ];
}

const SOURCE_REQUIRED = 'Select exactly one internal tariff or pricing group';

/** Postgres unique violation (a concurrent mapping with the same id won the race). */
function isUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === PG_UNIQUE_VIOLATION;
}

// OCPI tariff mappings publish company-wide pricing: site-restricted users get 404.
const MAPPING_SCOPE_NOT_FOUND = {
  error: 'Tariff mapping not found',
  code: 'MAPPING_NOT_FOUND',
} as const;

export function ocpiTariffRoutes(app: FastifyInstance): void {
  // GET /ocpi/tariff-mappings - list tariff mappings
  app.get(
    '/ocpi/tariff-mappings',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'List OCPI tariff mappings',
        operationId: 'listOcpiTariffMappings',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(tariffMappingQuery),
        response: {
          200: paginatedResponse(tariffMappingItem),
          404: errorWith('Tariff mapping not found', [ERROR_CODES.MAPPING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, MAPPING_SCOPE_NOT_FOUND))) return;
      const query = request.query as z.infer<typeof tariffMappingQuery>;
      const { page, limit, partnerId } = query;
      const offset = (page - 1) * limit;

      const where = partnerId != null ? eq(ocpiTariffMappings.partnerId, partnerId) : undefined;

      const [data, countRows] = await Promise.all([
        selectMappings()
          .where(where)
          .orderBy(...ocpiTariffMappingListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(ocpiTariffMappings)
          .where(where),
      ]);

      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // GET /ocpi/tariff-mappings/:id - get single tariff mapping
  app.get(
    '/ocpi/tariff-mappings/:id',
    {
      onRequest: [authorize('roaming:read')],
      schema: {
        tags: ['OCPI'],
        summary: 'Get a single OCPI tariff mapping',
        operationId: 'getOcpiTariffMapping',
        security: [{ bearerAuth: [] }],
        params: zodSchema(tariffMappingParams),
        response: {
          200: itemResponse(tariffMappingItem),
          404: errorWith('Tariff mapping not found', [ERROR_CODES.MAPPING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, MAPPING_SCOPE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof tariffMappingParams>;
      const mapping = await loadMapping(id);
      if (mapping == null) {
        await reply
          .status(404)
          .send({ error: 'Tariff mapping not found', code: 'MAPPING_NOT_FOUND' });
        return;
      }
      return mapping;
    },
  );

  // POST /ocpi/tariff-mappings - publish an internal tariff or pricing group
  app.post(
    '/ocpi/tariff-mappings',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Create OCPI tariff mapping',
        description:
          'Publishes an internal tariff or pricing group as an OCPI tariff. The OCPI tariff is generated from it on every partner request and push.',
        operationId: 'createOcpiTariffMapping',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createTariffMappingBody),
        response: {
          201: itemResponse(tariffMappingItem),
          400: mappingRefused,
          404: errorWith('Tariff mapping, tariff, pricing group, or partner not found', [
            ERROR_CODES.MAPPING_NOT_FOUND,
            ERROR_CODES.TARIFF_NOT_FOUND,
            ERROR_CODES.PRICING_GROUP_NOT_FOUND,
            ERROR_CODES.PARTNER_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, MAPPING_SCOPE_NOT_FOUND))) return;
      const body = parseZodRequest(createTariffMappingBody, request.body);
      const tariffId = body.tariffId ?? null;
      const pricingGroupId = body.pricingGroupId ?? null;
      const partnerId = body.partnerId ?? null;

      if ((tariffId == null) === (pricingGroupId == null)) {
        await sendValidationError(reply, SOURCE_REQUIRED, { source: SOURCE_REQUIRED });
        return;
      }
      if (!(await checkReferences(reply, { tariffId, pricingGroupId, partnerId }))) return;
      if (await kindIdTooLong(pricingGroupId, body.ocpiTariffId)) {
        await refuseTariffId(reply, OCPI_KIND_ID_TOO_LONG, 'OCPI_TARIFF_ID_TOO_LONG_FOR_GROUP');
        return;
      }
      if (await ocpiTariffIdTaken(body.ocpiTariffId, partnerId)) {
        await refuseTariffId(reply, OCPI_TARIFF_ID_TAKEN, 'OCPI_TARIFF_ID_TAKEN');
        return;
      }
      if (await kindIdCollision(body.ocpiTariffId, partnerId, pricingGroupId)) {
        await refuseTariffId(reply, OCPI_KIND_ID_COLLISION, 'OCPI_TARIFF_ID_COLLISION');
        return;
      }

      let createdId: number;
      try {
        const [created] = await db
          .insert(ocpiTariffMappings)
          .values({ ocpiTariffId: body.ocpiTariffId, partnerId, tariffId, pricingGroupId })
          .returning({ id: ocpiTariffMappings.id });
        if (created == null) throw new Error('Tariff mapping insert returned no row');
        createdId = created.id;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        await refuseTariffId(reply, OCPI_TARIFF_ID_TAKEN, 'OCPI_TARIFF_ID_TAKEN');
        return;
      }

      const created = { partnerId, ocpiTariffId: body.ocpiTariffId, tariffId, pricingGroupId };
      await publishOcpiTariffPush({ targets: await changedTargets(created) });
      await writeTariffMappingAudit(request, null, {
        id: createdId,
        ocpiTariffId: body.ocpiTariffId,
        partnerId,
        tariffId,
        pricingGroupId,
      });
      await reply.status(201).send(await loadMapping(createdId));
    },
  );

  // PATCH /ocpi/tariff-mappings/:id - update tariff mapping
  app.patch(
    '/ocpi/tariff-mappings/:id',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Update OCPI tariff mapping',
        operationId: 'updateOcpiTariffMapping',
        security: [{ bearerAuth: [] }],
        params: zodSchema(tariffMappingParams),
        body: zodSchema(updateTariffMappingBody),
        response: {
          200: itemResponse(tariffMappingItem),
          400: mappingRefused,
          404: errorWith('Tariff mapping, tariff, pricing group, or partner not found', [
            ERROR_CODES.MAPPING_NOT_FOUND,
            ERROR_CODES.TARIFF_NOT_FOUND,
            ERROR_CODES.PRICING_GROUP_NOT_FOUND,
            ERROR_CODES.PARTNER_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, MAPPING_SCOPE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof tariffMappingParams>;
      const body = parseZodRequest(updateTariffMappingBody, request.body);

      const [existing] = await db
        .select()
        .from(ocpiTariffMappings)
        .where(eq(ocpiTariffMappings.id, id))
        .limit(1);

      if (existing == null) {
        await reply
          .status(404)
          .send({ error: 'Tariff mapping not found', code: 'MAPPING_NOT_FOUND' });
        return;
      }

      if (body.tariffId != null && body.pricingGroupId != null) {
        await sendValidationError(reply, SOURCE_REQUIRED, { source: SOURCE_REQUIRED });
        return;
      }
      // Selecting a tariff clears the pricing group and the other way round.
      let tariffId = existing.tariffId;
      let pricingGroupId = existing.pricingGroupId;
      if (body.tariffId != null) {
        tariffId = body.tariffId;
        pricingGroupId = null;
      } else if (body.pricingGroupId != null) {
        pricingGroupId = body.pricingGroupId;
        tariffId = null;
      }
      const partnerId = body.partnerId !== undefined ? body.partnerId : existing.partnerId;
      const ocpiTariffId = body.ocpiTariffId ?? existing.ocpiTariffId;

      if (
        !(await checkReferences(reply, {
          tariffId: body.tariffId ?? null,
          pricingGroupId: body.pricingGroupId ?? null,
          partnerId: body.partnerId ?? null,
        }))
      ) {
        return;
      }
      if (await kindIdTooLong(pricingGroupId, ocpiTariffId)) {
        await refuseTariffId(reply, OCPI_KIND_ID_TOO_LONG, 'OCPI_TARIFF_ID_TOO_LONG_FOR_GROUP');
        return;
      }
      if (await ocpiTariffIdTaken(ocpiTariffId, partnerId, id)) {
        await refuseTariffId(reply, OCPI_TARIFF_ID_TAKEN, 'OCPI_TARIFF_ID_TAKEN');
        return;
      }
      if (await kindIdCollision(ocpiTariffId, partnerId, pricingGroupId, id)) {
        await refuseTariffId(reply, OCPI_KIND_ID_COLLISION, 'OCPI_TARIFF_ID_COLLISION');
        return;
      }

      try {
        await db
          .update(ocpiTariffMappings)
          .set({ ocpiTariffId, partnerId, tariffId, pricingGroupId, updatedAt: new Date() })
          .where(eq(ocpiTariffMappings.id, id));
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        await refuseTariffId(reply, OCPI_TARIFF_ID_TAKEN, 'OCPI_TARIFF_ID_TAKEN');
        return;
      }

      // Push the new tariff, and resync the old id and partner scope: a
      // partner that no longer gets this id has it deleted, or gets the
      // mapping for every partner it falls back to.
      // A pricing group mapping also pushes its per-kind ids (D-C).
      const targets = await changedTargets({ partnerId, ocpiTariffId, tariffId, pricingGroupId });
      if (
        existing.partnerId !== partnerId ||
        existing.ocpiTariffId !== ocpiTariffId ||
        existing.pricingGroupId !== pricingGroupId ||
        existing.tariffId !== tariffId
      ) {
        targets.push(
          ...(await changedTargets({
            partnerId: existing.partnerId,
            ocpiTariffId: existing.ocpiTariffId,
            tariffId: existing.tariffId,
            pricingGroupId: existing.pricingGroupId,
          })),
        );
      }
      // Each (partner, id, source) once.
      const unique = [...new Map(targets.map((t) => [JSON.stringify(t), t])).values()];
      await publishOcpiTariffPush({ targets: unique });
      await writeTariffMappingAudit(
        request,
        {
          id,
          ocpiTariffId: existing.ocpiTariffId,
          partnerId: existing.partnerId,
          tariffId: existing.tariffId,
          pricingGroupId: existing.pricingGroupId,
        },
        { id, ocpiTariffId, partnerId, tariffId, pricingGroupId },
      );

      return loadMapping(id);
    },
  );

  // DELETE /ocpi/tariff-mappings/:id - delete tariff mapping
  app.delete(
    '/ocpi/tariff-mappings/:id',
    {
      onRequest: [authorize('roaming:write')],
      schema: {
        tags: ['OCPI'],
        summary: 'Delete OCPI tariff mapping',
        description:
          'Stops publishing the OCPI tariff. Partners with a tariffs receiver get a DELETE, or the mapping for every partner when one has the same OCPI tariff id.',
        operationId: 'deleteOcpiTariffMapping',
        security: [{ bearerAuth: [] }],
        params: zodSchema(tariffMappingParams),
        response: {
          200: successResponse,
          404: errorWith('Tariff mapping not found', [ERROR_CODES.MAPPING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, MAPPING_SCOPE_NOT_FOUND))) return;
      const { id } = request.params as z.infer<typeof tariffMappingParams>;

      const [deleted] = await db
        .delete(ocpiTariffMappings)
        .where(eq(ocpiTariffMappings.id, id))
        .returning({
          partnerId: ocpiTariffMappings.partnerId,
          ocpiTariffId: ocpiTariffMappings.ocpiTariffId,
          tariffId: ocpiTariffMappings.tariffId,
          pricingGroupId: ocpiTariffMappings.pricingGroupId,
        });

      if (deleted == null) {
        await reply
          .status(404)
          .send({ error: 'Tariff mapping not found', code: 'MAPPING_NOT_FOUND' });
        return;
      }

      const removed = {
        partnerId: deleted.partnerId,
        ocpiTariffId: deleted.ocpiTariffId,
        tariffId: deleted.tariffId,
        pricingGroupId: deleted.pricingGroupId,
      };
      await publishOcpiTariffPush({ targets: await changedTargets(removed) });
      await writeTariffMappingAudit(request, { id, ...deleted }, null);
      return { success: true };
    },
  );
}
